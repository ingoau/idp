import { describe, expect, it } from 'vitest';
import { targetOf, type Continuation } from './flow.ts';
import { load } from '../config/test-helpers.ts';
import type { Runtime } from '../runtime.ts';

const { config } = load({
	'clients.yaml': `
version: 1
clients:
  app:
    redirect_uris: [https://app.example/cb]
    allowed_groups: ['*']
  mfa-app:
    redirect_uris: [https://mfa.example/cb]
    allowed_groups: ['*']
    level: mfa
`
});
const rt = { config } as unknown as Runtime;

function target(key: string, params: Record<string, string>) {
	const cont: Continuation = {
		kind: 'interaction',
		uid: 'x',
		details: { params } as unknown as InteractionDetails,
		client: config.clients.get(key)
	};
	return targetOf(rt, cont);
}

describe('targetOf (OIDC interaction)', () => {
	it('acr_values lists alternatives: the least demanding one counts', () => {
		expect(target('app', { acr_values: 'basic mfa strong' }).requirement.level).toBe('basic');
		expect(target('app', { acr_values: 'strong mfa' }).requirement.level).toBe('mfa');
		expect(target('app', { acr_values: 'strong' }).requirement.level).toBe('strong');
		expect(target('app', { acr_values: '1 2' }).requirement.level).toBe('basic');
	});

	it('acr_values can raise the client level, never lower it', () => {
		expect(target('mfa-app', { acr_values: 'basic' }).requirement.level).toBe('mfa');
		expect(target('mfa-app', { acr_values: 'strong' }).requirement.level).toBe('strong');
	});

	it('prompt=login and max_age=0 force re-authentication', () => {
		expect(target('app', { prompt: 'login' }).reauth).toBe(true);
		expect(target('app', { max_age: '0' }).reauth).toBe(true);
		expect(target('app', { max_age: '60' })).toMatchObject({
			reauth: false,
			requirement: { maxAge: 60_000 }
		});
	});
});
