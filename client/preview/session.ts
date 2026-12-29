/** One browser tab is one session. Reloading the page starts again. */
const current: { userId?: number } = {};
const session = Object.assign(() => (req: any) => {
  req.sessionID = 'preview';
  req.session = {
    get userId() { return current.userId; }, set userId(v) { current.userId = v; },
    regenerate(done: () => void) { current.userId = undefined; done(); }, destroy(done: () => void) { current.userId = undefined; done(); },
  };
}, {});
export default session;
