/**
 * Whether this copy of the app is a preview: a branch published at …/Lento/preview/ to try before it goes into the
 * live app (see README, "Trying a branch on your phone"). It lives on the same site as the live app, so the browser
 * would give both the same storage: a preview keeps its settings, sign-in and saved files under names of its own.
 */
declare const __LENTO_PREVIEW__: string;

/** The pull request a preview was built from, or "" for the live app. */
export const PREVIEW = typeof __LENTO_PREVIEW__ === "string" ? __LENTO_PREVIEW__ : "";

/** The first word of every name kept on this device ("lento.tempo", "lento-library"). */
export const NAMESPACE = PREVIEW ? "lento-preview" : "lento";
