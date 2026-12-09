import { signed_in, signed_out, type AuthState } from '$lib/components/auth';
import { createReducer } from '$lib/redux';
import { store } from '$lib/store';
import { createAction } from '@reduxjs/toolkit';
import { sharingStatus } from './list-details-state';
import { replaySharingContacts } from './sharing-contacts';

export interface UsersState {
	users: AuthState[];
}

export const add_user = createAction<AuthState>('add_user');

const initialState = {
	users: []
} as UsersState;

export function emailToUid(state: UsersState, email: string): string {
	const otherUser = state.users.filter((x) => x.email === email);
	if (otherUser.length >= 1) {
		return otherUser[0].uid || '';
	}
	return '';
}
function shareType(type: string) {
	return type === 'accept_pending_share' || type === 'revoke_share';
}
function filterPendingShares(uid: string, listid?: string) {
	const listId = listid || store.getState().ui.listId;
	return (requestId: string) =>
		store.getState().requests.requestIdToUid[requestId] === uid &&
		shareType(store.getState().requests.requestIdToRequest[requestId].type) &&
		(store.getState().requests.requestIdToRequest[requestId].payload === listId ||
			store.getState().requests.requestIdToRequest[requestId].payload.id === listId);
}

export function sharePending(users: UsersState, email: string) {
	const uid = emailToUid(users, email);
	const outgoingRequests = store
		.getState()
		.requests.outgoingRequests.filter(filterPendingShares(uid));
	return outgoingRequests.length > 0;
}

export function getSharedUsers(listId?: string): AuthState[] {
	const state = store.getState();
	return state.users.users.filter(
		(user) =>
			user.uid &&
			user.uid !== state.auth.uid &&
			sharingStatus(state.requests, listId || state.ui.listId, user.uid) === 'shared'
	);
}

export function shareAccepted(users: UsersState, email: string, listId?: string) {
	const uid = emailToUid(users, email);
	const completedRequests = store
		.getState()
		.requests.completedRequests.filter(filterPendingShares(uid, listId));
	if (completedRequests.length === 0) return false;
	const lastRequest = completedRequests[completedRequests.length - 1];
	const value = store.getState().requests.requestIdToAccepted[lastRequest];
	const isAccept =
		store.getState().requests.requestIdToRequest[lastRequest].type === 'accept_pending_share';
	return isAccept && value;
}

export const users = createReducer(initialState, (r) => {
	r.addCase(signed_in, () => initialState);
	r.addCase(signed_out, () => initialState);
	r.addCase(add_user, (state, action) => {
		const old = state.users.find((u) => u.uid === action.payload.uid);
		return {
			users: [...state.users.filter((u) => u !== old), { ...old, ...action.payload }]
		};
	});
	r.addDefault((state, action) => {
		if (action.type === 'CACHE_LOADED@INIT') return action.payload.users || initialState;
		const users = replaySharingContacts(state.users, action);
		return users === state.users ? state : { users };
	});
});
