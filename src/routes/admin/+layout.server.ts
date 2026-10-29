import type { LayoutServerLoad } from './$types';
import { adminLayout } from '#lib/server/web/admin.ts';

export const load: LayoutServerLoad = async (event) => adminLayout(event);
