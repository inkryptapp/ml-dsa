// Worst-case linear stack use of the linked module, read from its `llvm-objdump -d`
// disassembly. docs/wasm-build.md records the audit that uses this analysis.
//
// The analysis accepts only the stack frame shapes described at `readFrame` and direct calls.
// It rejects anything else, so that a compiler or build change that produces a new shape stops
// the build until the shape has been reviewed.

/** A function that allocates linear stack memory. */
export interface StackFrame {
  readonly name: string;
  /** Bytes the prologue subtracts from the stack pointer. */
  readonly size: number;
  /** Alignment the prologue rounds the frame base down to. 1 means no realignment. */
  readonly align: number;
  /**
   * False for a leaf that uses the bytes below the stack pointer without moving it. LLVM does
   * this for leaf frames of up to 128 bytes.
   */
  readonly movesStackPointer: boolean;
}

/** One function on a call path and what its frame adds below the stack pointer it starts with. */
export interface PathStep {
  readonly name: string;
  /** Bytes from the stack pointer on entry to the frame base, including `padding`. */
  readonly bytes: number;
  /** Bytes that realignment adds to the frame size at this stack pointer. */
  readonly padding: number;
}

export interface EntryStack {
  readonly entry: string;
  /** Bytes between the stack pointer on entry and the lowest frame base on any call path. */
  readonly peak: number;
  /** The deepest call path. Functions without a frame are left out. */
  readonly path: readonly PathStep[];
}

export interface StackAnalysis {
  /** Number of functions in the module. All of them are checked, reachable or not. */
  readonly functions: number;
  readonly frames: readonly StackFrame[];
  readonly entries: readonly EntryStack[];
}

interface Fn {
  readonly name: string;
  readonly instructions: readonly string[];
}

/**
 * Splits `llvm-objdump -d --no-show-raw-insn` output into functions, in function index order.
 * Throws when a function's listing holds a line it cannot read or stops before the final `end`.
 */
function parseFunctions(disassembly: string): Fn[] {
  const functions: { name: string; instructions: string[] }[] = [];
  let declared: number | undefined;
  for (const line of disassembly.split("\n")) {
    const header = /^[0-9a-f]+ <(.+)>:$/.exec(line)?.[1];
    if (header !== undefined) {
      if (header !== "CODE") {
        functions.push({ name: header, instructions: [] });
      }
      continue;
    }
    const count = /^\s+# (\d+) functions in section\.$/.exec(line)?.[1];
    if (count !== undefined) {
      declared = Number(count);
      continue;
    }
    const current = functions.at(-1);
    if (current === undefined || line.trim() === "" || /^\s+\.local /.test(line)) {
      continue;
    }
    const instruction = /^\s*[0-9a-f]+:\s+([^#]*)/.exec(line)?.[1];
    if (instruction === undefined) {
      throw new Error(`${current.name}: unrecognized disassembly line: ${line.trim()}`);
    }
    const text = instruction.trim().split(/\s+/).join(" ");
    // llvm-objdump prints a placeholder such as `<unknown>` for bytes it cannot decode.
    if (!/^[a-z][a-z0-9_.]*( |$)/.test(text)) {
      throw new Error(`${current.name}: undecoded instruction ${text}`);
    }
    current.instructions.push(text);
  }
  if (declared !== functions.length) {
    throw new Error(`disassembly declares ${declared} functions but lists ${functions.length}`);
  }
  const cut = functions.find((fn) => fn.instructions.at(-1) !== "end");
  if (cut !== undefined) {
    throw new Error(`${cut.name}: listing does not end with the end instruction`);
  }
  return functions;
}

// wasm-ld makes the stack pointer the module's first global.
const STACK_POINTER_GET = "global.get 0";
const STACK_POINTER_SET = "global.set 0";

// An exception could leave a function with its frame still allocated.
const EXCEPTION_HANDLING = new Set([
  "try",
  "try_table",
  "catch",
  "catch_all",
  "delegate",
  "throw",
  "throw_ref",
  "rethrow",
]);

const operand = (instruction: string | undefined, mnemonic: string): number | undefined => {
  const match = instruction === undefined ? null : /^(\S+) (-?\d+)$/.exec(instruction);
  return match?.[1] === mnemonic ? Number(match[2]) : undefined;
};

/**
 * Reads the function's frame from its prologue and checks every stack pointer write. Returns
 * undefined for a function that never touches the stack pointer.
 *
 * The prologue must be the function's first instructions:
 *
 *     global.get 0  [local.tee A  [local.set B  local.get A]]
 *     i32.const SIZE  i32.sub  [i32.const -ALIGN  i32.and]
 *     local.tee X  global.set 0
 *
 * A leaf may end the prologue with `local.set X` or `local.tee X` alone and leave the stack
 * pointer unmoved. It must then make no calls and never write the stack pointer.
 *
 * Every later `global.set 0` must restore the pointer the function was entered with: either
 * from a local that holds only that value (A or B), or as X + SIZE when there is no
 * realignment. A variable-sized allocation fits neither form.
 *
 * One restore must be outside every block, with no `return` or branch out of the function
 * before it, so that no path returns with the frame still allocated. Exception handling
 * instructions and globals other than the stack pointer are rejected in every function.
 */
function readFrame({ name, instructions }: Fn): StackFrame | undefined {
  const unsupported = instructions.find(
    (instruction) =>
      EXCEPTION_HANDLING.has(instruction.split(" ", 1)[0] ?? "") ||
      (instruction.startsWith("global.") &&
        instruction !== STACK_POINTER_GET &&
        instruction !== STACK_POINTER_SET),
  );
  if (unsupported !== undefined) {
    throw new Error(`${name}: unsupported ${unsupported}`);
  }
  const writes = instructions.filter((instruction) => instruction === STACK_POINTER_SET).length;
  const reads = instructions.filter((instruction) => instruction === STACK_POINTER_GET).length;
  if (reads === 0 && writes === 0) {
    return undefined;
  }
  if (reads !== 1) {
    throw new Error(`${name}: reads the stack pointer ${reads} times`);
  }
  const unrecognized = (what: string) => new Error(`${name}: unrecognized stack ${what}`);
  const assignments = (local: number) =>
    instructions.filter((i) => i === `local.set ${local}` || i === `local.tee ${local}`).length;

  let at = 0;
  const take = (mnemonic: string): number | undefined => {
    const value = operand(instructions[at], mnemonic);
    at += value === undefined ? 0 : 1;
    return value;
  };
  if (instructions[at++] !== STACK_POINTER_GET) {
    throw unrecognized("frame");
  }
  const entryPointers: number[] = [];
  const copy = take("local.tee");
  if (copy !== undefined) {
    entryPointers.push(copy);
    const saved = take("local.set");
    if (saved !== undefined) {
      entryPointers.push(saved);
      if (take("local.get") !== copy) {
        throw unrecognized("frame");
      }
    }
  }
  const size = take("i32.const");
  if (size === undefined || size <= 0 || instructions[at++] !== "i32.sub") {
    throw unrecognized("frame");
  }
  let align = 1;
  const mask = take("i32.const");
  if (mask !== undefined) {
    align = -mask;
    if (align <= 1 || (align & (align - 1)) !== 0 || instructions[at++] !== "i32.and") {
      throw unrecognized("frame");
    }
  }
  const base = take("local.tee");
  const movesStackPointer = base !== undefined && instructions[at] === STACK_POINTER_SET;
  if (base === undefined && take("local.set") === undefined) {
    throw unrecognized("frame");
  }

  if (!movesStackPointer) {
    if (writes > 0) {
      throw unrecognized("pointer write");
    }
    if (instructions.some((instruction) => instruction.startsWith("call"))) {
      throw new Error(`${name}: calls with a frame below the stack pointer`);
    }
    return { name, size, align, movesStackPointer };
  }

  const prologueWrite = at;
  instructions.forEach((instruction, index) => {
    if (instruction !== STACK_POINTER_SET || index === prologueWrite) {
      return;
    }
    const restored = operand(instructions[index - 1], "local.get");
    const fromEntryPointer =
      restored !== undefined && entryPointers.includes(restored) && assignments(restored) === 1;
    const fromFrameBase =
      align === 1 &&
      instructions[index - 1] === "i32.add" &&
      instructions[index - 2] === `i32.const ${size}` &&
      instructions[index - 3] === `local.get ${base}` &&
      assignments(base) === 1;
    if (!fromEntryPointer && !fromFrameBase) {
      throw unrecognized("pointer write");
    }
  });

  let depth = 0;
  let restored = false;
  for (const [index, instruction] of instructions.entries()) {
    const [mnemonic = "", target] = instruction.split(" ");
    if (["block", "loop", "if"].includes(mnemonic)) {
      depth++;
    } else if (mnemonic === "end") {
      depth--;
    } else if (instruction === STACK_POINTER_SET && index !== prologueWrite && depth === 0) {
      restored = true;
    }
    // A branch whose label is not an enclosing block leaves the function, like `return`.
    const leaves =
      mnemonic === "return" ||
      (mnemonic === "end" && depth < 0) ||
      (mnemonic.startsWith("br") && !(Number(target) < depth));
    if (leaves && !restored) {
      throw new Error(`${name}: may return without restoring the stack pointer`);
    }
  }
  return { name, size, align, movesStackPointer };
}

/** Direct callees by function index. Rejects indirect and tail calls. */
function readCallees({ name, instructions }: Fn, functions: number): number[] {
  const callees = new Set<number>();
  for (const instruction of instructions) {
    if (!/^(return_)?call/.test(instruction)) {
      continue;
    }
    const callee = operand(instruction, "call");
    if (callee === undefined) {
      throw new Error(`${name}: unsupported ${instruction}`);
    }
    if (callee >= functions) {
      throw new Error(`${name}: call to unknown function ${callee}`);
    }
    callees.add(callee);
  }
  return [...callees];
}

/**
 * Bounds the linear stack use of each entry point, entered with the stack pointer at
 * `stackPointer`. `entries` maps each exported name to its function index, so the analysis
 * starts at the function the export calls. The listing must give that function the same name.
 *
 * The bound is the lowest frame base on any path of direct calls. It assumes
 * that every call happens with the caller's whole frame allocated; a call made with less
 * allocated reaches no lower, because a frame base never moves down when the stack pointer
 * moves up.
 */
export function analyzeStack(
  disassembly: string,
  stackPointer: number,
  entries: Readonly<Record<string, number>>,
): StackAnalysis {
  const functions = parseFunctions(disassembly);
  const frames = functions.map(readFrame);
  const callees = functions.map((fn) => readCallees(fn, functions.length));

  interface Deepest {
    readonly lowest: number;
    readonly path: readonly PathStep[];
  }
  const known = new Map<string, Deepest>();
  const active: number[] = [];
  const deepest = (index: number, sp: number): Deepest => {
    const name = functions[index]?.name ?? "";
    if (active.includes(index)) {
      const cycle = [...active.slice(active.indexOf(index)), index];
      throw new Error(`recursive call path: ${cycle.map((i) => functions[i]?.name).join(", ")}`);
    }
    const key = `${index}@${sp}`;
    const cached = known.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const frame = frames[index];
    const base =
      frame === undefined ? sp : Math.floor((sp - frame.size) / frame.align) * frame.align;
    active.push(index);
    let below: Deepest = { lowest: base, path: [] };
    for (const callee of callees[index] ?? []) {
      const candidate = deepest(callee, base);
      if (candidate.lowest < below.lowest) {
        below = candidate;
      }
    }
    active.pop();
    const step =
      frame === undefined ? [] : [{ name, bytes: sp - base, padding: sp - base - frame.size }];
    const result = { lowest: below.lowest, path: [...step, ...below.path] };
    known.set(key, result);
    return result;
  };

  return {
    functions: functions.length,
    frames: frames.filter((frame) => frame !== undefined),
    entries: Object.entries(entries).map(([entry, index]) => {
      const label = functions[index]?.name;
      if (label !== entry) {
        throw new Error(`${entry}: export is function ${index}, which the listing names ${label}`);
      }
      const { lowest, path } = deepest(index, stackPointer);
      return { entry, peak: stackPointer - lowest, path };
    }),
  };
}

/**
 * SHA-256 of the module that the audit in docs/wasm-build.md covers. The vector suite and the
 * release gates identify the binary they ran on by this digest. A rebuilt module with another
 * digest needs a new audit before this value changes.
 */
export const AUDITED_SHA256 = "ec782fa2475020a3c35eae4669ab58f40416f3864b5468f12072883f33203238";

/**
 * The audited worst-case linear stack use of each entry point, in bytes. Every rebuild
 * recomputes these values from the linked module and fails when one differs, because the
 * audit in docs/wasm-build.md must then be repeated.
 */
export const STACK_BOUNDS: Readonly<Record<string, number>> = {
  mldsa44_keypair_internal: 27_232,
  mldsa44_signature_internal: 48_608,
  mldsa44_verify_internal: 28_960,
  mldsa65_keypair_internal: 42_592,
  mldsa65_signature_internal: 72_160,
  mldsa65_verify_internal: 44_608,
  mldsa87_keypair_internal: 71_008,
  mldsa87_signature_internal: 111_104,
  mldsa87_verify_internal: 73_280,
};

/**
 * Fails unless the analyzed bounds equal the audit record and the stack is 16-byte aligned and
 * at least twice the largest bound. The entry points run one after another on the same stack,
 * so the largest bound is the peak.
 */
export function checkStack(entries: readonly EntryStack[], stackSize: number): void {
  const problems: string[] = [];
  const bounds = new Map(entries.map(({ entry, peak }) => [entry, peak]));
  for (const entry of new Set([...Object.keys(STACK_BOUNDS), ...bounds.keys()])) {
    if (bounds.get(entry) !== STACK_BOUNDS[entry]) {
      problems.push(
        `${entry}: bound is ${bounds.get(entry)} bytes, audit record has ${STACK_BOUNDS[entry]}`,
      );
    }
  }
  const peak = Math.max(...bounds.values());
  if (stackSize % 16 !== 0) {
    problems.push(`stack of ${stackSize} bytes is not 16-byte aligned`);
  }
  if (stackSize < 2 * peak) {
    problems.push(`stack of ${stackSize} bytes is less than twice the ${peak}-byte peak`);
  }
  if (problems.length > 0) {
    throw new Error(
      `${problems.join("\n")}\nRepeat the stack audit described in docs/wasm-build.md.`,
    );
  }
}
