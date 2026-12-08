/**
 * Core validates with `zod/mini`: it keeps the bundled extension free of zod's runtime code
 * generation (`new Function`) and its unused validators (JWT, cards, IBAN …), which Marketplace
 * scanners flag. Mini ships no messages by default; importing this module loads English once.
 *
 * Schema files import `* as z from 'zod/mini'` themselves and import this file for its side
 * effect. Do not re-export the `z` namespace from here: a re-exported namespace object cannot be
 * tree-shaken, which pulls all of zod back into the bundle.
 */
import { config } from 'zod/mini';
import en from 'zod/v4/locales/en.js';

config(en());
