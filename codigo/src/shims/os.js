const os = { type: () => "Browser", release: () => "1.0", platform: () => "browser", EOL: "\n" };
export default os;
export const { type, release, platform } = os;
