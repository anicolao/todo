import { createReducer } from '$lib/redux';

// Version 7 caches may have advanced their list cursor before replay crashed on
// an edit whose item had not been created yet. Rebuild from the unchanged log.
export const CURRENT_SCHEMA_VERSION = 8;

export function isCompatibleCachedState(cachedState: any) {
	return cachedState?.schemaVersion === CURRENT_SCHEMA_VERSION;
}

export const schemaVersion = createReducer(CURRENT_SCHEMA_VERSION, (r) => {
	r.addDefault((state, action) => {
		if (action.type === 'CACHE_LOADED@INIT') {
			return action.payload.schemaVersion;
		}
		return state;
	});
});
