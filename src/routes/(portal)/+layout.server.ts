import type { LayoutServerLoad } from './$types';
import { portalLayout } from '#lib/server/web/portal.ts';

export const load: LayoutServerLoad = async (event) => portalLayout(event);
