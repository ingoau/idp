// Static check: every server load, form action and endpoint under /admin and the portal calls a
// guard itself. Layout guards are not enough: SvelteKit can skip re-running a layout load (e.g.
// `__data.json?x-sveltekit-invalidated=001`), so a page load without its own guard leaks data.
import { describe, expect, it } from 'vitest';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

const ROOTS = ['src/routes/admin', 'src/routes/(portal)'];
const FILES = /^\+(page|layout)\.server\.ts$|^\+server\.ts$/;
const GUARDS = new Set(['requireUser', 'requireAdmin', 'requireAdminLevel', 'requireFactorChange']);
// Wrappers that guard internally: `run` and `adminLayout` (web/admin.ts) call requireAdmin,
// `portalLayout` (web/portal.ts) calls requireUser.
const WRAPPERS = new Set(['run', 'adminLayout', 'portalLayout']);
// Action maps that are guarded where they are defined.
const GUARDED_MAPS = new Set(['commonActions']);
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'fallback']);

function walk(dir: string): string[] {
	return readdirSync(dir).flatMap((n) => {
		const p = join(dir, n);
		return statSync(p).isDirectory() ? walk(p) : FILES.test(n) ? [p] : [];
	});
}

function calledNames(node: ts.Node): Set<string> {
	const out = new Set<string>();
	const visit = (n: ts.Node) => {
		if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) out.add(n.expression.text);
		ts.forEachChild(n, visit);
	};
	visit(node);
	return out;
}

function check(file: string): string[] {
	const src = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
	// Local helpers that (transitively) call a guard, e.g. `function guard(event)`.
	const helpers = new Map<string, ts.Node>();
	for (const st of src.statements) {
		if (ts.isFunctionDeclaration(st) && st.name) helpers.set(st.name.text, st);
		if (ts.isVariableStatement(st))
			for (const d of st.declarationList.declarations)
				if (ts.isIdentifier(d.name) && d.initializer) helpers.set(d.name.text, d.initializer);
	}
	const memo = new Map<string, boolean>();
	const guards = (node: ts.Node, seen = new Set<string>()): boolean => {
		for (const name of calledNames(node)) {
			if (GUARDS.has(name) || WRAPPERS.has(name)) return true;
			const h = helpers.get(name);
			if (h && !seen.has(name)) {
				seen.add(name);
				if (!memo.has(name)) memo.set(name, guards(h, seen));
				if (memo.get(name)) return true;
			}
		}
		return false;
	};

	const problems: string[] = [];
	for (const st of src.statements) {
		if (!ts.isVariableStatement(st)) continue;
		if (!st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
		for (const d of st.declarationList.declarations) {
			if (!ts.isIdentifier(d.name) || !d.initializer) continue;
			const name = d.name.text;
			let init = d.initializer;
			while (ts.isSatisfiesExpression(init) || ts.isAsExpression(init)) init = init.expression;
			if (name === 'load' || METHODS.has(name)) {
				if (!guards(init)) problems.push(`${name} has no guard`);
			} else if (name === 'actions') {
				if (ts.isIdentifier(init) && GUARDED_MAPS.has(init.text)) continue;
				if (!ts.isObjectLiteralExpression(init)) {
					problems.push('actions is not an object literal');
					continue;
				}
				for (const p of init.properties) {
					if (ts.isSpreadAssignment(p)) {
						if (!(ts.isIdentifier(p.expression) && GUARDED_MAPS.has(p.expression.text)))
							problems.push('actions spreads an unknown map');
						continue;
					}
					const key = p.name && ts.isIdentifier(p.name) ? p.name.text : '?';
					if (!guards(p)) problems.push(`action ${key} has no guard`);
				}
			}
		}
	}
	return problems.map((p) => `${relative(process.cwd(), file)}: ${p}`);
}

describe('route guards', () => {
	const files = ROOTS.flatMap(walk);

	it('finds the route files', () => {
		expect(files.length).toBeGreaterThan(10);
	});

	it('every admin and portal load, action and endpoint calls a guard', () => {
		expect(files.flatMap(check)).toEqual([]);
	});

	it('flags a load without a guard', () => {
		const tmp = join(process.cwd(), 'node_modules/.tmp-guard/+page.server.ts');
		mkdirSync(join(tmp, '..'), { recursive: true });
		writeFileSync(
			tmp,
			`export const load = async ({ locals }) => ({ x: locals.rt });\nexport const actions = { a: async (e) => { requireUser(e); }, b: async () => 1 };`
		);
		try {
			expect(check(tmp).map((p) => p.split(': ')[1])).toEqual([
				'load has no guard',
				'action b has no guard'
			]);
		} finally {
			rmSync(join(tmp, '..'), { recursive: true, force: true });
		}
	});
});
