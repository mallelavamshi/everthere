/** Server text that is for developers: a `field:` prefix, a camelCase name, or a body-parsing complaint. Never shown to people. */
export const technical = (m: string): boolean => /^\s*[\w.]+\s*:/.test(m) || /[a-z][A-Z]/.test(m) || /json|zod|undefined|null|\{|\}/i.test(m);
