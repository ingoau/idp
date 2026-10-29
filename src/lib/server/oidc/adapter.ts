// oidc-provider storage in the same SQLite file.
import type { Adapter, AdapterPayload } from 'oidc-provider';
import type { Runtime } from '../runtime.ts';

const GRANTABLE = new Set([
	'AccessToken',
	'AuthorizationCode',
	'RefreshToken',
	'DeviceCode',
	'ClientCredentials',
	'BackchannelAuthenticationRequest'
]);

export function adapterFactory(rt: Runtime) {
	return class SqliteAdapter implements Adapter {
		model: string;
		constructor(model: string) {
			this.model = model;
		}
		key(id: string) {
			return `${this.model}:${id}`;
		}
		async upsert(id: string, payload: AdapterPayload, expiresIn: number) {
			const row = {
				id: this.key(id),
				model: this.model,
				payload: JSON.stringify(payload),
				expires_at: expiresIn ? Date.now() + expiresIn * 1000 : null,
				grant_id: GRANTABLE.has(this.model) ? (payload.grantId ?? null) : null,
				user_code: payload.userCode ?? null,
				uid: payload.uid ?? null,
				consumed_at: null,
				account_id: payload.accountId ?? null,
				client_id: payload.clientId ?? null
			};
			await rt.db
				.insertInto('oidc_store')
				.values(row)
				.onConflict((oc) =>
					oc
						.column('id')
						.doUpdateSet({
							payload: row.payload,
							expires_at: row.expires_at,
							grant_id: row.grant_id,
							user_code: row.user_code,
							uid: row.uid,
							account_id: row.account_id,
							client_id: row.client_id
						})
				)
				.execute();
		}
		private async findWhere(col: 'id' | 'uid' | 'user_code', value: string) {
			const q = rt.db.selectFrom('oidc_store').selectAll().where('model', '=', this.model);
			const row = await (
				col === 'id' ? q.where('id', '=', this.key(value)) : q.where(col, '=', value)
			).executeTakeFirst();
			if (!row) return undefined;
			if (row.expires_at && row.expires_at < Date.now()) return undefined;
			const payload = JSON.parse(row.payload) as AdapterPayload;
			if (row.consumed_at) payload.consumed = Math.floor(row.consumed_at / 1000);
			return payload;
		}
		find(id: string) {
			return this.findWhere('id', id);
		}
		findByUid(uid: string) {
			return this.findWhere('uid', uid);
		}
		findByUserCode(code: string) {
			return this.findWhere('user_code', code);
		}
		async consume(id: string) {
			await rt.db
				.updateTable('oidc_store')
				.set({ consumed_at: Date.now() })
				.where('id', '=', this.key(id))
				.execute();
		}
		async destroy(id: string) {
			await rt.db.deleteFrom('oidc_store').where('id', '=', this.key(id)).execute();
		}
		async revokeByGrantId(grantId: string) {
			await rt.db.deleteFrom('oidc_store').where('grant_id', '=', grantId).execute();
		}
	};
}

export async function pruneOidcStore(rt: Runtime) {
	await rt.db.deleteFrom('oidc_store').where('expires_at', '<', Date.now()).execute();
}
