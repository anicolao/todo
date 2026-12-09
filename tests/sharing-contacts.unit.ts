import { describe, expect, it } from 'vitest';
import { emailRecipient, replaySharingContacts } from '$lib/components/sharing-contacts';
import {
	initialState,
	requests,
	outgoing_request,
	incoming_request,
	accept_request
} from '$lib/components/requests';
import { sharingStatus } from '$lib/components/list-details-state';
import type { AuthState } from '$lib/components/auth';

describe('sharing history contacts', () => {
	it('replays old UID-only incoming and outgoing shares, including revoked relationships', () => {
		let contacts: AuthState[] = [];
		for (const action of [
			outgoing_request({
				id: 'old',
				uid: 'bob',
				action: { type: 'accept_pending_share', payload: 'A' }
			}),
			incoming_request({
				id: 'in',
				uid: 'alice',
				action: { type: 'accept_pending_share', payload: 'B' }
			}),
			outgoing_request({
				id: 'revoke',
				uid: 'bob',
				action: { type: 'revoke_share', payload: { id: 'A' } }
			})
		])
			contacts = replaySharingContacts(contacts, action);
		expect(contacts.map((contact) => contact.uid).sort()).toEqual(['alice', 'bob']);
	});
	it('resolves email contacts to UID in either stream order without losing identity', () => {
		const outgoing = outgoing_request({
			id: 'invite',
			uid: emailRecipient('Bob@Example.com'),
			action: { type: 'accept_pending_share', payload: 'A', contact: { email: 'bob@example.com' } }
		});
		const ack = {
			...accept_request({ id: 'invite' }),
			creator: 'bob',
			target: 'me',
			creatorName: 'Bob',
			creatorEmail: 'bob@example.com'
		};
		for (const actions of [
			[outgoing, ack],
			[ack, outgoing]
		]) {
			let contacts: AuthState[] = [];
			let state = initialState;
			for (const action of actions) {
				contacts = replaySharingContacts(contacts, action);
				state = requests(state, action);
			}
			expect(contacts).toEqual([{ uid: 'bob', email: 'bob@example.com', name: 'Bob' }]);
			expect(state.requestIdToUid.invite).toBe('bob');
			expect(state.outgoingRequests).toEqual([]);
		}
	});
	it('retains completed decisions when invitations replay from the email stream', () => {
		const share = incoming_request({
			id: 'invite',
			uid: 'alice',
			action: { type: 'accept_pending_share', payload: 'A' }
		});
		let state = requests(initialState, share);
		state = requests(state, accept_request({ id: 'invite' }));
		state = requests(state, share);
		expect(state.incomingRequests).toEqual([]);
	});
	it('cancellation closes the pending invitation for sender and recipient', () => {
		const action = { type: 'cancel_share_invitation', payload: { id: 'invite', listId: 'A' } };
		let incoming = requests(
			initialState,
			incoming_request({
				id: 'invite',
				uid: 'alice',
				action: { type: 'accept_pending_share', payload: 'A' }
			})
		);
		incoming = requests(
			incoming,
			incoming_request({ id: 'invite-cancelled', uid: 'alice', action })
		);
		expect(incoming.incomingRequests).toEqual([]);
		expect(incoming.requestIdToAccepted.invite).toBe(false);
		expect(sharingStatus(incoming, 'A', 'alice')).toBe('available');
	});
});
