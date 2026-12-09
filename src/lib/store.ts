import { auth, type AuthState } from '$lib/components/auth';
import { lists } from '$lib/components/lists';
import { labels } from '$lib/components/labels';
import { schemaVersion } from '$lib/components/schema';
import { uiSettings } from '$lib/components/UiSettings';
import { users } from '$lib/components/users';
import { combineReducers, configureStore, createStore, type AnyAction } from '@reduxjs/toolkit';
import type { DocumentChange, DocumentData } from 'firebase/firestore';
import type { Writable } from 'svelte/store';
import { items } from './components/items';
import { incoming_request, requests } from './components/requests';
import { ui } from './components/ui';
import { cache } from './components/cache';
import { openDB } from 'idb';

const startTime = new Date().getTime();
let lastTime = startTime;

export function logTime(message: string) {
	const now = new Date().getTime();
	console.log(now - startTime + ' ms Δ' + (now - lastTime) + ' ms ' + message);
	lastTime = now;
}

export function handleDocChanges(
	docChanges: DocumentChange<DocumentData>[],
	user: AuthState,
	isANormalAction: boolean
) {
	// console.log('handleDocChanges start', docChanges);
	const requestShouldBeAutoExecuted = (data: any) =>
		data.creator === user.uid || data.type === 'accept_request' || data.type === 'reject_request';
	let count = 0;
	docChanges.forEach((change) => {
		if (change.type === 'added' || (change.type === 'modified' && change.doc)) {
			let doc = change.doc;
			// A share batch's local apply event can precede its server-side editor grant.
			// Wait for acknowledgement before opening a listener that requires that grant.
			if (
				doc.metadata.hasPendingWrites &&
				(doc.data().invitationId || ['accept_request', 'reject_request'].includes(doc.data().type))
			)
				return;
			let data = {
				...doc.data(),
				firebase_doc_id: doc.id,
				isANormalAction
			} as unknown as AnyAction;
			if (isANormalAction || requestShouldBeAutoExecuted(data)) {
				store.dispatch(data);
				++count;
			} else {
				delete data.timestamp;
				store.dispatch(incoming_request({ id: doc.id, uid: data.creator, action: data }));
				++count;
			}
		}
	});
	const skipped =
		count >= docChanges.length ? '' : ' skipped ' + (docChanges.length - count) + ' actions';
	logTime('...handleDocChanges did ' + count + ' action' + (count !== 1 ? 's' : '') + skipped);
}

function svelteStoreEnhancer(createStoreApi: (arg0: any, arg1: any) => any) {
	return function (reducer: any, initialState: any) {
		const reduxStore = createStoreApi(reducer, initialState);
		let callbackCount = 0;
		let keysCallbackCount: { [k: string]: number } = {};
		let lastItems: any = null;
		let lastKey: { [k: string]: any } = {};
		return {
			...reduxStore,
			subscribe(fn: (arg0: any) => void) {
				fn(reduxStore.getState());

				return reduxStore.subscribe(() => {
					callbackCount++;
					Object.keys(reduxStore.getState()).forEach((k) => {
						if (reduxStore.getState()[k] !== lastKey[k]) {
							lastKey[k] = reduxStore.getState()[k];
							keysCallbackCount[k] = keysCallbackCount[k] + 1 || 1;
						}
					});
					if (callbackCount % 10000 === 0) {
						Object.keys(reduxStore.getState()).forEach((k) => {
							logTime(`$store callback #${callbackCount} (${k}: ${keysCallbackCount[k]})`);
						});
					}
					fn(reduxStore.getState());
				});
			}
		};
	};
}

const reducer = {
	schemaVersion,
	auth,
	uiSettings,
	ui,
	lists,
	labels,
	items,
	requests,
	cache,
	users
};
const reduxStore = configureStore({
	reducer,
	enhancers: [svelteStoreEnhancer],
	middleware: [],
	devTools: { maxAge: 100000 }
});
export type ReduxStore = typeof reduxStore;
export type GlobalState = ReturnType<typeof reduxStore.getState>;
export type SvelteStore = Writable<GlobalState>;

let rebasedLocalActions: AnyAction[] = [];
const CACHE_INTERVAL = 1000;
const ACTIONS_THAT_REMOVE_LIST_ACCESS = new Set(['delete_list', 'revoke_share']);
let timestampOfPendingCache = Infinity;
export function enableCaching() {
	timestampOfPendingCache = 0;
}
let cacheWriteTimeout: number | undefined = undefined;

function getCacheBoundaryTimestamp(stateToCache: GlobalState) {
	return Math.max(
		stateToCache.cache.timestamp || 0,
		...Object.values(stateToCache.lists.listIdToTimestamp || {}).filter(
			(timestamp) => typeof timestamp === 'number' && timestamp > 0
		)
	);
}

async function writeCacheState(stateToCache: GlobalState, timestamp: number) {
	console.log(`Write the database! @ ${new Date().getTime()} for time ${timestamp}`);
	const db = await openDB('TODOS', 1, {
		upgrade(db) {
			const store = db.createObjectStore('state');
		}
	});
	const me = stateToCache.auth.email;
	if (me) {
		await db.put('state', stateToCache, me);
	}
}

export function writeCacheNow() {
	if (cacheWriteTimeout !== undefined) {
		window.clearTimeout(cacheWriteTimeout);
		cacheWriteTimeout = undefined;
	}
	const stateToCache = serverSideStore.getState();
	const timestamp = getCacheBoundaryTimestamp(stateToCache);
	timestampOfPendingCache = timestamp;
	return writeCacheState(stateToCache, timestamp);
}

function scheduleCacheState(stateToCache: GlobalState, timestamp: number) {
	timestampOfPendingCache = timestamp;
	if (cacheWriteTimeout !== undefined) {
		window.clearTimeout(cacheWriteTimeout);
	}
	cacheWriteTimeout = window.setTimeout(async () => {
		cacheWriteTimeout = undefined;
		await writeCacheState(stateToCache, timestamp);
	}, CACHE_INTERVAL);
}
const combinedReducers = combineReducers(reducer);
const serverSideStore = reduxStore as ReduxStore & SvelteStore;
// Save flows must wait for the action listener, not just the network write:
// Firestore can resolve a write before the confirmed actions reach this store.
const confirmedActionObservers = new Set<(id: string) => void>();
export function observeConfirmedActions(ids: string[]) {
	const pending = new Set(ids);
	let resolve: () => void;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	const observer = (id: string) => {
		pending.delete(id);
		if (pending.size === 0) {
			confirmedActionObservers.delete(observer);
			resolve();
		}
	};
	if (pending.size === 0) resolve!();
	else confirmedActionObservers.add(observer);
	return { promise, cancel: () => confirmedActionObservers.delete(observer) };
}

const rebasingReducer = (state: GlobalState | undefined, action: AnyAction) => {
	// console.log('REBASING hook in place!', action);
	if (action.timestamp !== null) {
		if (action.timestamp !== undefined) {
			// console.log('server side action: ', action);
			if (action.timestamp.seconds >= timestampOfPendingCache) {
				// persist this prior state. Now we know there is an action after it,
				// there is no chance of overlap.
				// assert serverSideStore.getState().cache.timestamp === state.cache.timestamp
				scheduleCacheState(serverSideStore.getState(), action.timestamp.seconds);
			}
		} else {
			// console.log('UI or Cache action: ', action);
		}
		const timestamp = action.timestamp ? action.timestamp.seconds : 0;
		delete action.timestamp;
		const localActionIndex = rebasedLocalActions.findIndex(
			(localAction) => localAction.firebase_doc_id === action.firebase_doc_id
		);
		if (localActionIndex >= 0) {
			rebasedLocalActions = [
				...rebasedLocalActions.slice(0, localActionIndex),
				...rebasedLocalActions.slice(localActionIndex + 1)
			];
		}
		action.timestamp = timestamp;
		serverSideStore.dispatch(action);
		// These can be the last actions a former editor is allowed to read. Persist
		// their resulting state immediately; otherwise the debounced write still
		// contains the list and a reload can resurrect it after access is removed.
		if (ACTIONS_THAT_REMOVE_LIST_ACCESS.has(action.type)) void writeCacheNow();
		if (action.firebase_doc_id)
			confirmedActionObservers.forEach((observer) => observer(action.firebase_doc_id));
	} else {
		// console.log('client side action: ', action);
		delete action.timestamp;
		if (
			!rebasedLocalActions.some(
				(localAction) => localAction.firebase_doc_id === action.firebase_doc_id
			)
		) {
			rebasedLocalActions.push(action as AnyAction);
		}
	}
	let replayedState = serverSideStore.getState();
	rebasedLocalActions.forEach((action) => {
		replayedState = combinedReducers(replayedState, action);
	});
	return replayedState;
};

export let store = createStore(
	rebasingReducer,
	serverSideStore.getState(),
	svelteStoreEnhancer
) as ReduxStore & SvelteStore;

export function discardLocalAction(firebaseDocId: string) {
	rebasedLocalActions = rebasedLocalActions.filter(
		(action) => action.firebase_doc_id !== firebaseDocId
	);
	// Re-run the rebasing reducer so subscribers see state without the rejected local action.
	store.dispatch({ type: 'DISCARD_LOCAL_ACTION@INIT' });
}
