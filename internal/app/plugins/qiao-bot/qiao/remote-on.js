// Whether Bots can reach the user's other computers. The community edition has no account
// and no remote access: the tools (list_devices, message_remote_bot) are not registered and
// the model is told nothing about other computers. On only in tests of that code.
export const REMOTE_ON = process.env.QIAO_BOT_REMOTE === '1'
