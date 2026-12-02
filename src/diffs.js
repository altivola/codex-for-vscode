function patchSides(diff) {
  const before = [];
  const after = [];
  let oldRemaining = 0;
  let newRemaining = 0;
  let hunks = 0;
  for (const line of diff.replace(/\r\n/g, '\n').split('\n')) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      if (oldRemaining || newRemaining) return undefined;
      const location = line.trimEnd();
      before.push(location);
      after.push(location);
      oldRemaining = Number(header[2] ?? 1);
      newRemaining = Number(header[4] ?? 1);
      hunks++;
      continue;
    }
    if (!hunks || line === '\\ No newline at end of file') continue;
    if (!line && !oldRemaining && !newRemaining) continue;
    const [prefix] = line;
    if (prefix === ' ' || prefix === '-') {
      before.push(line.slice(1));
      oldRemaining--;
    }
    if (prefix === ' ' || prefix === '+') {
      after.push(line.slice(1));
      newRemaining--;
    }
    if (![' ', '-', '+'].includes(prefix) || oldRemaining < 0 || newRemaining < 0) return undefined;
  }
  if (!hunks || oldRemaining || newRemaining) return undefined;
  return { before: before.join('\n'), after: after.join('\n') };
}

module.exports = { patchSides };
