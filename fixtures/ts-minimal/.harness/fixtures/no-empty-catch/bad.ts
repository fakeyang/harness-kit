try {
  throw new Error('boom');
} catch {
}

try {
  throw new Error('boom');
} catch (error) {
  /* */
}
