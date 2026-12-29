import { expect, test } from '@playwright/test';
import { seedAuthUsers, installAuthSession } from '../helpers/auth';
import { resetEmulators, firestoreEmulatorOrigin, emulatorProjectId } from '../helpers/emulator';
import { ensureListMenuVisible, closeModalDrawerIfOpen } from '../helpers/task-details';

const user = {
	uid: 'legacy-share-recipient',
	email: 'legacy-share@example.com',
	password: 'password',
	name: 'Recipient',
	photoUrl: ''
};
const listId = 'imported-shopping';
function value(v: any): any {
	if (typeof v === 'string') return { stringValue: v };
	if (typeof v === 'number') return { integerValue: String(v) };
	if (typeof v === 'boolean') return { booleanValue: v };
	return {
		mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, item]) => [k, value(item)])) }
	};
}

test('a shared imported list loads when completion predates creation and repairs a broken cache', async ({
	page,
	request
}) => {
	await resetEmulators(request);
	await seedAuthUsers(request, [user]);
	const seed = async (path: string, action: any, time?: string) => {
		const fields = value(action).mapValue.fields;
		if (time) fields.timestamp = { timestampValue: time };
		const response = await request.patch(
			`${firestoreEmulatorOrigin}/v1/projects/${emulatorProjectId}/databases/(default)/documents/${path}`,
			{
				headers: { authorization: 'Bearer owner' },
				data: { fields }
			}
		);
		expect(response.ok(), await response.text()).toBe(true);
	};
	await seed(`editors/${listId}/sharer/editor`, { email: 'sharer@example.com' });
	await seed(`lists/${listId}/actions/name`, {
		type: 'rename_list',
		payload: { id: listId, name: 'Imported Shopping' },
		timestamp: 0
	});
	await seed(
		`lists/${listId}/actions/early-completion`,
		{
			type: 'complete_item',
			creator: 'sharer',
			payload: {
				list_id: listId,
				id: 'apples',
				completed: true,
				completed_time: 1678987938529,
				description: 'Imported apples'
			}
		},
		'2023-03-16T17:32:18.529Z'
	);
	await seed(
		`lists/${listId}/actions/create-apples`,
		{
			type: 'create_item',
			creator: 'sharer',
			payload: { list_id: listId, id: 'apples', description: 'Imported apples' }
		},
		'2023-03-16T18:20:24.756Z'
	);
	await seed(
		`lists/${listId}/actions/create-bread`,
		{
			type: 'create_item',
			creator: 'sharer',
			payload: { list_id: listId, id: 'bread', description: 'Fresh bread' }
		},
		'2023-03-16T18:20:25.000Z'
	);
	await seed(
		`from/sharer/to/${user.uid}/requests/invitation`,
		{ type: 'accept_pending_share', creator: 'sharer', target: user.uid, payload: listId },
		'2023-03-16T19:00:00.000Z'
	);
	await installAuthSession(page, request, user);
	await page.goto('/profile');
	await ensureListMenuVisible(page);
	const row = page.locator('.mdc-drawer .list-menu-item').filter({ hasText: 'Imported Shopping' });
	await expect(row).toBeVisible();
	await row.click();
	await row.locator('button.material-icons').filter({ hasText: 'check' }).click();
	await closeModalDrawerIfOpen(page, 'Imported Shopping');
	await expect(page.getByLabel('Task Fresh bread', { exact: true })).toBeVisible();
	await expect(page.getByLabel('Task Imported apples', { exact: true })).toHaveCount(0);
	await page.goto('/completed');
	await expect(page.getByLabel('Task Imported apples', { exact: true })).toBeVisible();

	// Reproduce the old cache: the list cursor advanced, but no items were loaded.
	await expect
		.poll(async () =>
			page.evaluate(async (email) => {
				const db = await new Promise<IDBDatabase>((resolve) => {
					const open = indexedDB.open('TODOS', 1);
					open.onsuccess = () => resolve(open.result);
				});
				const state = await new Promise<any>((resolve) => {
					const get = db.transaction('state').objectStore('state').get(email);
					get.onsuccess = () => resolve(get.result);
				});
				db.close();
				return state?.lists?.visibleLists?.includes('imported-shopping') || false;
			}, user.email)
		)
		.toBe(true);
	await page.evaluate(
		async ({ email, listId }) => {
			const db = await new Promise<IDBDatabase>((resolve) => {
				const open = indexedDB.open('TODOS', 1);
				open.onsuccess = () => resolve(open.result);
			});
			const cached = await new Promise<any>((resolve) => {
				const get = db.transaction('state').objectStore('state').get(email);
				get.onsuccess = () => resolve(get.result);
			});
			cached.schemaVersion = 7;
			cached.items = { listIdToListOfItems: {} };
			cached.lists.listIdToTimestamp[listId] = 1678987938;
			cached.lists.listIdToBoundaryActionIds = { [listId]: ['early-completion'] };
			await new Promise<void>((resolve, reject) => {
				const tx = db.transaction('state', 'readwrite');
				tx.objectStore('state').put(cached, email);
				tx.oncomplete = () => resolve();
				tx.onerror = () => reject(tx.error);
			});
			db.close();
		},
		{ email: user.email, listId }
	);
	await page.reload();
	await expect(page.getByLabel('Task Imported apples', { exact: true })).toBeVisible();
	await page.goto(`/lists?listId=${listId}`);
	await expect(page.getByLabel('Task Fresh bread', { exact: true })).toBeVisible();
});
