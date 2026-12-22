// The browser app's files, as packed by build.mjs. Their URLs carry the file's own hash, so /assets/* can be cached for a
// year and a deploy only makes browsers download the files that changed.
import { BUILT } from './built.js';

const file = (name) => `/assets/dist/${name}?v=${BUILT[name]}`;
export const HL_URL = file('hl.js');
export const appTags = () => `<link rel="stylesheet" href="${file('app.css')}">\n<script type="module" src="${file('app.js')}"></script>`;
