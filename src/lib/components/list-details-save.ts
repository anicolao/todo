import {
	collection,
	doc,
	getDocs,
	orderBy,
	query,
	serverTimestamp,
	writeBatch,
	type DocumentReference
} from 'firebase/firestore';
import type { AnyAction } from '@reduxjs/toolkit';
import firebase from '$lib/firebase';
import {
	discardLocalAction,
	handleDocChanges,
	observeConfirmedActions,
	store,
	writeCacheNow
} from '$lib/store';
import { shouldReplayListAction } from '$lib/list-action-replay';
import {
	accept_pending_share,
	create_label,
	delete_list,
	rename_list,
	revoke_share
} from './lists';
import { add_label_predicate, remove_label_predicate, set_label_query } from './labels';
import { outgoing_request } from './requests';
import { addNewList, actorDetails, newListId } from '$lib/sharing';
import { recipientEmail } from './sharing-contacts';
import { sharingStatus } from './list-details-state';

// A setting is one atomic batch, including outgoing-request bookkeeping. There
// can be no half-sent sharing selection or half-applied membership selection.
export function listSettingsSession(listId: string) {
	let committed: (() => Promise<void>) | undefined;
	let labelId: string | undefined;
	async function run(
		build: (
			add: (ref: DocumentReference, action: AnyAction, target?: string) => void,
			uid: string,
			batch: ReturnType<typeof writeBatch>
		) => Promise<void> | void
	) {
		if (committed) {
			await committed();
			committed = undefined;
			return;
		}
		const state = store.getState();
		const uid = state.auth.uid;
		if (!uid || state.lists.listIdToList[listId] === undefined) throw new Error('List unavailable');
		const batch = writeBatch(firebase.firestore);
		const ownIds: string[] = [];
		const allIds: string[] = [];
		const listIds = new Set<string>();
		const add = (ref: DocumentReference, action: AnyAction, target?: string) => {
			batch.set(ref, {
				...action,
				...actorDetails(),
				timestamp: serverTimestamp(),
				...(target ? { target } : {})
			});
			allIds.push(ref.id);
			if (target === uid) ownIds.push(ref.id);
			if (ref.parent.parent?.parent.id === 'lists') listIds.add(ref.parent.parent.id);
		};
		await build(add, uid, batch);
		const confirmed = observeConfirmedActions(ownIds);
		try {
			await batch.commit();
		} catch (error) {
			confirmed.cancel();
			allIds.forEach(discardLocalAction);
			throw error;
		}
		// Retain this completion stage on failure: retry must never submit a second
		// invitation or create another label after the batch has already committed.
		committed = async () => {
			await confirmed.promise;
			for (const id of listIds) {
				const snapshot = await getDocs(
					query(collection(firebase.firestore, 'lists', id, 'actions'), orderBy('timestamp'))
				);
				const current = store.getState().lists;
				const changes = snapshot.docChanges().filter((change) => {
					const time = change.doc.data().timestamp;
					return (
						time &&
						shouldReplayListAction(
							change.doc.id,
							time,
							current.listIdToTimestamp[id] || 0,
							current.listIdToBoundaryActionIds?.[id]
						)
					);
				});
				handleDocChanges(changes, store.getState().auth, true);
			}
			await writeCacheNow();
		};
		await committed();
		committed = undefined;
	}
	const listAction = (id: string) => doc(collection(firebase.firestore, 'lists', id, 'actions'));
	const request = (uid: string, target: string) =>
		doc(collection(firebase.firestore, 'from', uid, 'to', target, 'requests'));
	return {
		get committed() {
			return !!committed;
		},
		rename: (name: string) =>
			run((add) => {
				if (!name.trim()) throw new Error('Name required');
				add(listAction(listId), rename_list({ id: listId, name: name.trim() }));
			}),
		remove: () => run((add) => add(listAction(listId), delete_list(listId))),
		share: (changes: Record<string, boolean>, contacts = store.getState().users.users) =>
			run((add, uid, batch) => {
				for (const [target, selected] of Object.entries(changes)) {
					const requests = store.getState().requests;
					const status = sharingStatus(requests, listId, target);
					if (status === 'removal') throw new Error('Sharing changed elsewhere');
					const pending = requests.outgoingRequests.find(
						(id) =>
							requests.requestIdToUid[id] === target &&
							requests.requestIdToRequest[id]?.payload === listId
					);
					const contact = contacts.find((person) => person.uid === target);
					const action: AnyAction = {
						...(selected ? accept_pending_share(listId) : revoke_share({ id: listId })),
						listName: store.getState().lists.listIdToList[listId],
						...(contact ? { contact } : {}),
						...(recipientEmail(target) ? { targetEmail: recipientEmail(target) } : {})
					};
					let ref = request(uid, target);
					if (!selected && pending) {
						action.type = 'cancel_share_invitation';
						action.payload = { id: pending, listId };
						ref = doc(ref.parent, `${pending}-cancelled`);
					} else if (!selected) {
						if (target.startsWith('email:'))
							throw new Error('Invitation changed; reopen Sharing before removing access.');
						batch.delete(doc(firebase.firestore, 'editors', listId, target, 'editor'));
					}
					add(ref, action, target);
					// targetEmail belongs only on the addressed invitation, not our private copy.
					add(request(uid, uid), outgoing_request({ id: ref.id, uid: target, action }), uid);
				}
			}),
		labels: (changes: Record<string, boolean>, newName?: string) =>
			run(async (add, uid, batch) => {
				for (const [id, selected] of Object.entries(changes)) {
					const action = (selected ? add_label_predicate : remove_label_predicate)({
						label_id: id,
						predicate: { type: 'id', id: listId }
					});
					add(listAction(id), action);
				}
				if (newName?.trim()) {
					labelId ??= newListId();
					addNewList(batch, labelId, uid, newName.trim(), 'label');
					add(request(uid, uid), create_label({ id: labelId, name: newName.trim() }), uid);
					add(listAction(labelId), rename_list({ id: labelId, name: newName.trim() }));
					add(
						listAction(labelId),
						set_label_query({
							label_id: labelId,
							query: { type: 'or', predicates: [{ type: 'id', id: listId }] }
						})
					);
				}
			})
	};
}
