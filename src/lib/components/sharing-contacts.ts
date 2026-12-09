import type { AnyAction } from '@reduxjs/toolkit';
import type { AuthState } from './auth';

export const emailRecipient = (email: string) =>
	`email:${encodeURIComponent(email.trim().toLowerCase())}`;
export function recipientEmail(id: string) {
	try {
		return id.startsWith('email:') ? decodeURIComponent(id.slice(6)) : undefined;
	} catch {
		return undefined;
	}
}

/** Contacts are a projection of sharing actions, including declined and revoked shares. */
export function replaySharingContacts(contacts: AuthState[], action: AnyAction): AuthState[] {
	const remember = (person: AuthState) => {
		if (!person.uid) return contacts;
		const email = (person.email || recipientEmail(person.uid))?.trim().toLowerCase();
		const existing = contacts.find((c) => c.uid === person.uid || (!!email && c.email === email));
		const uid = existing?.uid && !existing.uid.startsWith('email:') ? existing.uid : person.uid;
		const merged = { ...existing, ...person, uid, ...(email ? { email } : {}) };
		return [...contacts.filter((c) => c !== existing), merged];
	};
	if (action.type === 'outgoing_request') {
		const share = action.payload.action;
		if (share?.type !== 'accept_pending_share' && share?.type !== 'revoke_share') return contacts;
		return remember({ uid: action.payload.uid, ...share.contact });
	}
	if (action.type === 'incoming_request') {
		const share = action.payload.action;
		if (share?.type !== 'accept_pending_share' && share?.type !== 'revoke_share') return contacts;
		return remember({
			uid: action.payload.uid,
			...(share.creatorName ? { name: share.creatorName } : {}),
			...(share.creatorEmail ? { email: share.creatorEmail } : {})
		});
	}
	if ((action.type === 'accept_request' || action.type === 'reject_request') && action.creator) {
		return remember({
			uid: action.creator,
			...(action.creatorName ? { name: action.creatorName } : {}),
			...(action.creatorEmail ? { email: action.creatorEmail } : {})
		});
	}
	return contacts;
}
