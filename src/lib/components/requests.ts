import { createReducer } from '$lib/redux';
import { createAction, type AnyAction } from '@reduxjs/toolkit';

export interface RequestsState {
	outgoingRequests: string[];
	incomingRequests: string[];
	completedRequests: string[];
	requestIdToRequest: { [k: string]: AnyAction };
	requestIdToUid: { [k: string]: string };
	requestIdToAccepted: { [k: string]: boolean };
	requestIdToResponder?: { [k: string]: string };
	requestIdToCancelled?: { [k: string]: boolean };
}

export const outgoing_request = createAction<{ id: string; uid: string; action: AnyAction }>(
	'outgoing_request'
);
export const incoming_request = createAction<{ id: string; uid: string; action: AnyAction }>(
	'incoming_request'
);
export interface ShareDecision {
	id: string;
	sharerUid?: string;
	invitationTarget?: string;
	listId?: string;
}
export const accept_request = createAction<ShareDecision>('accept_request');
export const reject_request = createAction<ShareDecision>('reject_request');

export const initialState = {
	outgoingRequests: [],
	incomingRequests: [],
	completedRequests: [],
	requestIdToAccepted: {},
	requestIdToRequest: {},
	requestIdToUid: {}
} as RequestsState;

export const requests = createReducer(initialState, (r) => {
	r.addCase(outgoing_request, (state, { payload }) => {
		state = { ...state };
		state.requestIdToRequest = { ...state.requestIdToRequest };
		if (payload.action.type === 'cancel_share_invitation')
			return cancelled(state, payload.action.payload);
		state.requestIdToRequest[payload.id] = payload.action;
		state.requestIdToUid = { ...state.requestIdToUid };
		state.requestIdToUid[payload.id] = payload.uid.startsWith('email:')
			? state.requestIdToResponder?.[payload.id] || payload.uid
			: payload.uid;
		if (payload.action.type === 'accept_request' || payload.action.type === 'reject_request') {
			// don't wait for an ack of an ack
			state.completedRequests = [...new Set([...state.completedRequests, payload.id])];
		} else {
			if (
				!state.completedRequests.includes(payload.id) &&
				!state.outgoingRequests.includes(payload.id)
			)
				state.outgoingRequests = [...state.outgoingRequests, payload.id];
		}
		return state;
	});

	r.addCase(incoming_request, (state, { payload }) => {
		state = { ...state };
		state.requestIdToRequest = { ...state.requestIdToRequest };
		state.requestIdToRequest[payload.id] = payload.action;
		state.requestIdToUid = { ...state.requestIdToUid };
		state.requestIdToUid[payload.id] = payload.uid;
		if (payload.action.type === 'cancel_share_invitation')
			return cancelled(state, payload.action.payload);
		state.incomingRequests = [...state.incomingRequests];
		if (
			!state.completedRequests.includes(payload.id) &&
			!state.incomingRequests.includes(payload.id)
		)
			state.incomingRequests.push(payload.id);
		return state;
	});
	function ack(state: RequestsState, payload: { id: string }, accepted: boolean) {
		state = { ...state };
		state.outgoingRequests = state.outgoingRequests.filter((id: string) => id !== payload.id);
		state.incomingRequests = state.incomingRequests.filter((id: string) => id !== payload.id);
		state.completedRequests = [...new Set([...state.completedRequests, payload.id])];
		state.requestIdToAccepted = { ...state.requestIdToAccepted };
		state.requestIdToAccepted[payload.id] = accepted;
		return state;
	}
	function cancelled(state: RequestsState, payload: { id: string }) {
		return {
			...ack(state, payload, false),
			requestIdToCancelled: { ...state.requestIdToCancelled, [payload.id]: true }
		};
	}

	r.addCase(accept_request, (state, action) => {
		state = ack(state, action.payload, true);
		if (action.creator && action.creator !== action.target) {
			state.requestIdToResponder = {
				...state.requestIdToResponder,
				[action.payload.id]: action.creator
			};
			if (state.requestIdToUid[action.payload.id]?.startsWith('email:'))
				state.requestIdToUid = { ...state.requestIdToUid, [action.payload.id]: action.creator };
		}
		return state;
	});
	r.addCase(reject_request, (state, action) => {
		state = ack(state, action.payload, false);
		if (action.creator && action.creator !== action.target) {
			state.requestIdToResponder = {
				...state.requestIdToResponder,
				[action.payload.id]: action.creator
			};
			if (state.requestIdToUid[action.payload.id]?.startsWith('email:'))
				state.requestIdToUid = { ...state.requestIdToUid, [action.payload.id]: action.creator };
		}
		return state;
	});
	r.addDefault((state, action) => {
		if (action.type === 'CACHE_LOADED@INIT') {
			return action.payload.requests;
		}
		return state;
	});
});
