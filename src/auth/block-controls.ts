const actions = ["left", "right", "turn", "counter", "flip", "down", "drop", "hold"];
const code = /^(Arrow(Left|Right|Up|Down)|Shift(Left|Right)|Comma|Period|Slash|Backslash|Semicolon|Quote|Minus|Equal|Backquote|Bracket(Left|Right)|Key[A-Z]|Digit\d|Space|Enter|Backspace|Home|End|PageUp|PageDown|Insert|Delete|Numpad(\d|Add|Subtract|Multiply|Divide|Decimal|Enter))$/;
const ranges = { das: [0, 300, 5], arr: [0, 100, 1], speed: [2, 60, 1], volume: [0, 100, 5] };

export function validBlockControls(input: Record<string, unknown>) {
  if (!input || Object.keys(input).length !== 5) return false;
  const keys = input.keys as Record<string, unknown>;
  if (!keys || typeof keys !== "object") return false;
  // Older clients omit restart and reserve R.
  const legacy = !Object.hasOwn(keys, "restart");
  if (Object.keys(keys).length !== actions.length + Number(!legacy)) return false;
  const values = [...actions.map(action => keys[action]), legacy ? "KeyR" : keys.restart];
  if (new Set(values).size !== actions.length + 1 || !values.every(v => typeof v === "string" && code.test(v))) return false;
  return Object.entries(ranges).every(([name, [min, max, step]]) => {
    const n = input[name];
    return typeof n === "number" && Number.isInteger(n) && n >= min && n <= max && (n - min) % step === 0;
  });
}
