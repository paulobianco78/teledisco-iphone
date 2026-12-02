export const inspect = Object.assign((x) => String(x), { custom: Symbol.for("nodejs.util.inspect.custom") });
export default { inspect };
