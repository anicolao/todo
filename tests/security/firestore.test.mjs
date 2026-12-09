import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import {
	initializeTestEnvironment,
	assertFails,
	assertSucceeds
} from '@firebase/rules-unit-testing';
import {
	collection,
	collectionGroup,
	doc,
	getDoc,
	getDocs,
	query,
	where,
	serverTimestamp,
	setDoc,
	deleteDoc,
	writeBatch
} from 'firebase/firestore';

let env;
const projectId = 'demo-todo-sharing-rules';
const registered = (uid, email = `${uid}@example.com`, verified = true) =>
	env
		.authenticatedContext(uid, {
			email,
			email_verified: verified,
			firebase: { sign_in_provider: 'google.com' }
		})
		.firestore();
const anonymous = (uid) =>
	env.authenticatedContext(uid, { firebase: { sign_in_provider: 'anonymous' } }).firestore();
const path = (sender, target, id) => `from/${sender}/to/${target}/requests/${id}`;
const event = (creator, target, type, payload, extra = {}) => ({
	creator,
	target,
	type,
	payload,
	...extra,
	timestamp: serverTimestamp()
});
const send = (
	db,
	sender,
	target,
	id,
	type = 'accept_pending_share',
	payload = 'legacy-list',
	extra = {}
) => setDoc(doc(db, path(sender, target, id)), event(sender, target, type, payload, extra));
const grant = (list, uid) => `editors/${list}/${uid}/editor`;
const decision = (db, uid, sender, target, id, accept = true, list = 'legacy-list') => {
	const batch = writeBatch(db);
	const payload = { id, sharerUid: sender, invitationTarget: target, listId: list };
	const type = accept ? 'accept_request' : 'reject_request';
	const suffix = accept ? 'accepted' : 'rejected';
	for (const recipient of [uid, sender])
		batch.set(
			doc(db, path(uid, recipient, `${id}-${suffix}`)),
			event(uid, recipient, type, payload)
		);
	batch.set(
		doc(db, `from/${sender}/to/${target}/decisions/${id}`),
		event(uid, sender, type, payload)
	);
	if (accept) {
		batch.set(doc(db, grant(list, uid)), {
			email: '',
			invitationId: id,
			inviterUid: sender,
			invitationTarget: target
		});
		batch.set(
			doc(db, path(uid, uid, `${id}-apply`)),
			event(uid, uid, 'accept_pending_share', list, {
				invitationId: id,
				sharerUid: sender,
				invitationTarget: target
			})
		);
	}
	return batch.commit();
};
before(async () => {
	env = await initializeTestEnvironment({
		projectId,
		firestore: { rules: await readFile('firestore.rules', 'utf8') }
	});
});
after(async () => {
	await env?.cleanup();
});
beforeEach(async () => {
	await env.clearFirestore();
	await env.withSecurityRulesDisabled(async (ctx) => {
		const db = ctx.firestore();
		await setDoc(doc(db, grant('legacy-list', 'alice')), { email: 'alice@example.com' });
		await setDoc(doc(db, 'users/alice@example.com'), {
			uid: 'alice',
			email: 'alice@example.com',
			notificationToken: 'private'
		});
		await setDoc(doc(db, 'profiles/alice'), { name: 'Alice', photo: null });
		await setDoc(doc(db, 'lists/legacy-list/actions/name'), {
			type: 'rename_list',
			payload: { id: 'legacy-list', name: 'Shopping' },
			creator: 'alice',
			timestamp: 0
		});
		await setDoc(doc(db, 'activity/legacy-list'), { seconds: 1 });
	});
});
test('private users records cannot be enumerated, read or overwritten by another account', async () => {
	for (const db of [
		anonymous('bot'),
		registered('bob'),
		env.unauthenticatedContext().firestore()
	]) {
		await assertFails(getDocs(collection(db, 'users')));
		await assertFails(getDoc(doc(db, 'users/alice@example.com')));
		await assertFails(
			setDoc(doc(db, 'users/alice@example.com'), { uid: 'bot', email: 'alice@example.com' })
		);
	}
	const alice = registered('alice');
	await assertSucceeds(getDoc(doc(alice, 'users/alice@example.com')));
	await assertSucceeds(
		setDoc(doc(alice, 'users/alice@example.com'), {
			uid: 'alice',
			email: 'alice@example.com',
			notificationToken: 'updated'
		})
	);
	await assertFails(
		setDoc(doc(alice, 'users/alice@example.com'), { uid: 'bob', email: 'alice@example.com' })
	);
	await assertFails(
		setDoc(doc(registered('alice', 'alice@example.com', false), 'users/alice@example.com'), {
			uid: 'alice',
			email: 'alice@example.com'
		})
	);
});
test('profiles only expose minimal fields by exact UID; anonymous callers cannot inspect others', async () => {
	await assertSucceeds(getDoc(doc(registered('bob'), 'profiles/alice')));
	await assertFails(getDocs(collection(registered('bob'), 'profiles')));
	await assertFails(getDoc(doc(anonymous('bot'), 'profiles/alice')));
	await assertSucceeds(
		setDoc(doc(anonymous('bot'), 'profiles/bot'), { name: 'Phone assistant', photo: null })
	);
	await assertFails(
		setDoc(doc(registered('alice'), 'profiles/alice'), { name: 'Alice', notificationToken: 'oops' })
	);
});
test('a legacy list cannot be claimed by creating its missing parent or an editor document', async () => {
	const db = anonymous('bot');
	await assertFails(setDoc(doc(db, grant('legacy-list', 'bot')), { email: '' }));
	await assertFails(getDocs(collection(db, 'lists/legacy-list/actions')));
	await assertFails(getDoc(doc(db, 'activity/legacy-list')));
	await assertFails(
		setDoc(doc(registered('bob'), 'lists/legacy-list'), {
			createdBy: 'bob',
			kind: 'list',
			createdAt: serverTimestamp()
		})
	);
});
test('new list bootstrap is atomic, uses a fresh namespace, and grants no owner privileges', async () => {
	const db = registered('alice');
	const id = 'todo-12345678-1234-1234-1234-123456789abc';
	const batch = writeBatch(db);
	batch.set(doc(db, `lists/${id}`), {
		createdBy: 'alice',
		kind: 'list',
		createdAt: serverTimestamp()
	});
	batch.set(doc(db, grant(id, 'alice')), { email: 'alice@example.com' });
	batch.set(doc(db, `lists/${id}/actions/name`), {
		creator: 'alice',
		timestamp: 0,
		type: 'rename_list',
		payload: { id, name: 'New' }
	});
	await assertSucceeds(batch.commit());
	await assertFails(setDoc(doc(registered('bob'), grant(id, 'bob')), { email: 'bob@example.com' }));
});
test('UID invitation grants an anonymous editor access only after a valid acceptance', async () => {
	const bot = anonymous('bot');
	await assertSucceeds(send(registered('alice'), 'alice', 'bot', 'invite'));
	await assertSucceeds(getDoc(doc(bot, path('alice', 'bot', 'invite'))));
	await assertFails(decision(anonymous('intruder'), 'intruder', 'alice', 'bot', 'invite'));
	await assertSucceeds(decision(bot, 'bot', 'alice', 'bot', 'invite'));
	await assertFails(
		send(registered('alice'), 'alice', 'bot', 'invite-cancelled', 'cancel_share_invitation', {
			id: 'invite',
			listId: 'legacy-list'
		})
	);
	await assertSucceeds(getDocs(collection(bot, 'lists/legacy-list/actions')));
	await assertSucceeds(
		setDoc(doc(bot, 'lists/legacy-list/actions/item'), {
			creator: 'bot',
			timestamp: serverTimestamp(),
			type: 'create_item',
			payload: { list_id: 'legacy-list', id: 'sugar', description: 'icing sugar' }
		})
	);
	await assertFails(getDoc(doc(bot, 'users/alice@example.com')));
	await assertFails(getDocs(collection(bot, 'activity')));
	// An anonymous editor can also share. All editors have the same sharing permissions.
	await assertSucceeds(send(bot, 'bot', 'bob', 'second'));
	await assertSucceeds(decision(registered('bob'), 'bob', 'bot', 'bob', 'second'));
	await assertSucceeds(deleteDoc(doc(registered('bob'), grant('legacy-list', 'bot'))));
	await assertFails(getDocs(collection(bot, 'lists/legacy-list/actions')));
	await assertFails(decision(bot, 'bot', 'alice', 'bot', 'invite'));
	await assertFails(
		setDoc(doc(bot, grant('legacy-list', 'bot')), {
			email: '',
			invitationId: 'invite',
			inviterUid: 'alice',
			invitationTarget: 'bot'
		})
	);
});
test('email invitations are readable and consumable only by the verified recipient', async () => {
	const target = 'email:bob%40example.com';
	await assertSucceeds(
		send(
			registered('alice'),
			'alice',
			target,
			'email-invite',
			'accept_pending_share',
			'legacy-list',
			{ targetEmail: 'bob@example.com' }
		)
	);
	for (const db of [
		registered('eve'),
		registered('bob', 'bob@example.com', false),
		anonymous('bot')
	]) {
		await assertFails(getDoc(doc(db, path('alice', target, 'email-invite'))));
	}
	const bob = registered('bob');
	await assertSucceeds(
		getDocs(query(collectionGroup(bob, 'requests'), where('targetEmail', '==', 'bob@example.com')))
	);
	await assertSucceeds(decision(bob, 'bob', 'alice', target, 'email-invite'));
});
test('declined, cancelled and invalidated invitations cannot grant access', async () => {
	const alice = registered('alice');
	const bot = anonymous('bot');
	await send(alice, 'alice', 'bot', 'decline');
	await assertSucceeds(decision(bot, 'bot', 'alice', 'bot', 'decline', false));
	await assertFails(decision(bot, 'bot', 'alice', 'bot', 'decline'));
	await send(alice, 'alice', 'bot', 'cancel');
	await assertSucceeds(
		send(alice, 'alice', 'bot', 'cancel-cancelled', 'cancel_share_invitation', {
			id: 'cancel',
			listId: 'legacy-list'
		})
	);
	await assertFails(decision(bot, 'bot', 'alice', 'bot', 'cancel'));
	await send(alice, 'alice', 'bot', 'stale');
	await env.withSecurityRulesDisabled((ctx) =>
		deleteDoc(doc(ctx.firestore(), grant('legacy-list', 'alice')))
	);
	await assertFails(decision(bot, 'bot', 'alice', 'bot', 'stale'));
});
test('events are immutable, authored, list-bound and cannot forge acknowledgements or arbitrary actions', async () => {
	const alice = registered('alice');
	const bot = anonymous('bot');
	await assertFails(
		send(bot, 'bot', 'alice', 'fake', 'accept_request', {
			id: 'missing',
			sharerUid: 'alice',
			invitationTarget: 'bot',
			listId: 'legacy-list'
		})
	);
	await assertFails(send(bot, 'bot', 'alice', 'spam'));
	await assertFails(send(bot, 'alice', 'bot', 'forgery'));
	await assertFails(send(bot, 'bot', 'bot', 'apply', 'accept_pending_share'));
	await assertFails(
		send(alice, 'alice', 'alice', 'poison', 'create_item', { list_id: 'other', id: 'item' })
	);
	await assertFails(
		setDoc(doc(alice, 'lists/legacy-list/actions/cross-list'), {
			creator: 'alice',
			timestamp: serverTimestamp(),
			type: 'create_item',
			payload: { list_id: 'other', id: 'x', description: 'bad' }
		})
	);
	await assertFails(
		setDoc(doc(alice, 'lists/legacy-list/actions/impersonate'), {
			creator: 'bob',
			timestamp: serverTimestamp(),
			type: 'rename_list',
			payload: { id: 'legacy-list', name: 'bad' }
		})
	);
	await send(alice, 'alice', 'bot', 'immutable');
	await assertFails(send(alice, 'alice', 'bot', 'immutable'));
	await assertFails(deleteDoc(doc(alice, path('alice', 'bot', 'immutable'))));
	await assertSucceeds(
		getDocs(query(collectionGroup(bot, 'requests'), where('target', '==', 'bot')))
	);
	await assertFails(getDocs(collectionGroup(bot, 'requests')));
});
