import { describe, expect, it } from 'vitest';
import {
	items,
	initialState,
	create_item,
	complete_item,
	describe_item,
	star_item,
	set_due_date,
	remove_due_date,
	reorder_item,
	complete_forever,
	uncomplete_item
} from '$lib/components/items';

const list_id = 'legacy-shopping';
const id = 'imported-item';
const create = create_item({ list_id, id, description: 'Imported item' });
const complete = complete_item({
	list_id,
	id,
	completed: true,
	completed_time: 1678987938529,
	description: 'Imported item'
});

describe('item edits before creation', () => {
	it('retains a completion before the first item and still loads the remaining list', () => {
		let state = items(initialState, complete);
		expect(state.listIdToListOfItems[list_id]).toBeUndefined();
		state = items(state, create_item({ list_id, id: 'other', description: 'Another item' }));
		state = items(state, create);
		expect(state.listIdToListOfItems[list_id].itemIds).toEqual([id, 'other']);
		expect(state.listIdToListOfItems[list_id].itemIdToItem[id]).toMatchObject({
			completed: true,
			completedTimestamp: 1678987938529
		});
		expect(state.deferredItemActions).toBeUndefined();
	});

	it('keeps multiple deferred edits in their original order', () => {
		const edits = [
			describe_item({
				list_id,
				id,
				orig_description: 'Imported item',
				description: 'Updated item'
			}),
			complete,
			uncomplete_item({ list_id, id }),
			star_item({ list_id, id, starred: true, star_timestamp: 42 })
		];
		const expected = edits.reduce(items, items(initialState, create));
		const deferred = edits.reduce(items, initialState);
		expect(items(deferred, create)).toEqual(expected);
	});

	it('persists deferred events through a cache reload and keeps lists isolated', () => {
		const pending = items(initialState, complete);
		let restored = items(initialState, {
			type: 'CACHE_LOADED@INIT',
			payload: { items: structuredClone(pending) }
		});
		restored = items(
			restored,
			create_item({ list_id: 'another-list', id, description: 'Different item' })
		);
		expect(restored.listIdToListOfItems['another-list'].itemIdToItem[id].completed).toBe(false);
		restored = items(restored, create);
		expect(restored.listIdToListOfItems[list_id].itemIdToItem[id].completed).toBe(true);
		expect(restored.deferredItemActions).toBeUndefined();
	});

	it('does not apply duplicate deliveries of the same deferred event twice', () => {
		const event = { ...complete, firebase_doc_id: 'completion-event' };
		const state = items(items(initialState, event), event);
		expect(
			items(state, create).listIdToListOfItems[list_id].itemIdToItem[id].prevCompletedTimestamp
		).toEqual([0]);
	});

	it('waits for both items referenced by a reorder', () => {
		let state = items(initialState, create);
		state = items(state, reorder_item({ list_id, id, goes_before: 'target' }));
		state = items(state, create_item({ list_id, id: 'target', description: 'Target' }));
		expect(state.listIdToListOfItems[list_id].itemIds).toEqual([id, 'target']);
		expect(state.deferredItemActions).toBeUndefined();
	});

	for (const edit of [
		describe_item({ list_id, id, orig_description: 'Imported item', description: 'Updated item' }),
		star_item({ list_id, id, starred: true, star_timestamp: 42 }),
		set_due_date({ list_id, id, due_date: { year: 2027, month: 1, day: 1 } }),
		remove_due_date({ list_id, id }),
		complete_forever({ list_id, id }),
		uncomplete_item({ list_id, id })
	])
		it(`replays ${edit.type} after its missing creation`, () => {
			expect(items(items(initialState, edit), create)).toEqual(
				items(items(initialState, create), edit)
			);
		});
});
