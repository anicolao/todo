import { doc, getDoc, serverTimestamp, writeBatch, type WriteBatch } from 'firebase/firestore';
import firebase from './firebase';
import { store } from './store';
import { accept_pending_share, revoke_share, rename_list } from './components/lists';
import { accept_request, reject_request } from './components/requests';
import type { AnyAction } from '@reduxjs/toolkit';

export const newListId = () => `todo-${crypto.randomUUID()}`;
export function actorDetails() {
	const user = firebase.auth.currentUser;
	if (!user) throw new Error('Sign in before sharing.');
	return {
		creator: user.uid,
		...(user.displayName ? { creatorName: user.displayName } : {}),
		...(user.emailVerified && user.email ? { creatorEmail: user.email.toLowerCase() } : {})
	};
}

/** A first grant is tied to a newly allocated ID, not the absence of a legacy parent document. */
export function addNewList(
	batch: WriteBatch,
	id: string,
	uid: string,
	name: string,
	kind = 'list'
) {
	batch.set(doc(firebase.firestore, 'lists', id), {
		createdBy: uid,
		kind,
		createdAt: serverTimestamp()
	});
	batch.set(doc(firebase.firestore, 'editors', id, uid, 'editor'), {
		email: firebase.auth.currentUser?.email || ''
	});
	batch.set(doc(firebase.firestore, 'lists', id, 'actions', 'name'), {
		...rename_list({ id, name }),
		creator: uid,
		timestamp: 0
	});
}

/** Acceptance consumes an immutable invitation with immutable acknowledgement actions. */
export async function decideShare(requestId: string, accepted: boolean) {
	const state = store.getState();
	const user = firebase.auth.currentUser;
	const incoming = state.requests.requestIdToRequest[requestId];
	if (!user || !incoming) throw new Error('Invitation unavailable.');
	const sharer = state.requests.requestIdToUid[requestId];
	const target = incoming.target || user.uid;
	const invitation = doc(firebase.firestore, 'from', sharer, 'to', target, 'requests', requestId);
	const snapshot = await getDoc(invitation);
	if (!snapshot.exists()) throw new Error('Invitation unavailable.');
	const original = snapshot.data();
	if (!['accept_pending_share', 'revoke_share'].includes(original.type))
		throw new Error('Not a sharing invitation.');
	const listId = typeof original.payload === 'string' ? original.payload : original.payload.id;
	const remove = original.type === 'revoke_share';
	if (remove && !accepted) throw new Error('Removal cannot be declined.');
	const batch = writeBatch(firebase.firestore);
	const decision = (accepted ? accept_request : reject_request)({
		id: requestId,
		sharerUid: sharer,
		invitationTarget: target,
		listId
	});
	const suffix = accepted ? 'accepted' : 'rejected';
	const add = (recipient: string, id: string, action: AnyAction) =>
		batch.set(doc(firebase.firestore, 'from', user.uid, 'to', recipient, 'requests', id), {
			...action,
			...actorDetails(),
			target: recipient,
			timestamp: serverTimestamp()
		});
	add(user.uid, `${requestId}-${suffix}`, decision);
	add(sharer, `${requestId}-${suffix}`, decision);
	batch.set(doc(firebase.firestore, 'from', sharer, 'to', target, 'decisions', requestId), {
		...decision,
		...actorDetails(),
		target: sharer,
		timestamp: serverTimestamp()
	});
	if (accepted) {
		if (!remove)
			batch.set(doc(firebase.firestore, 'editors', listId, user.uid, 'editor'), {
				email: user.email || '',
				invitationId: requestId,
				inviterUid: sharer,
				invitationTarget: target
			});
		add(user.uid, `${requestId}-apply`, {
			...(remove ? revoke_share({ id: listId }) : accept_pending_share(listId)),
			invitationId: requestId,
			sharerUid: sharer,
			invitationTarget: target,
			...(original.listName ? { listName: original.listName } : {})
		});
	}
	await batch.commit();
}
