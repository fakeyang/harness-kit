try {
  throw new Error('boom');
} catch (error) {
  console.error(error);
}

try {
  throw new Error('optional config');
} catch {
  // Optional configuration is not present in every environment.
}

try {
  throw new Error('optional config');
} catch (error) {
  /*
   * Keep defaults when optional configuration cannot be parsed.
   * The failure is intentionally ignored here.
   */
}

try {
  throw new Error('rethrow');
} catch (error) {
  throw error;
}
