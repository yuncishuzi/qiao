//go:build !darwin

package app

// quickOthersPlayingNow: not known here yet, so never said (the sentences go
// on as without it). Windows, once the quick box runs there: the sessions
// of the default render endpoint (IAudioSessionManager2 →
// IAudioSessionEnumerator), one of another process active
// (AudioSessionStateActive) with its peak meter (IAudioMeterInformation)
// above zero, the endpoint not headphones (its form factor).
func quickOthersPlayingNow() bool { return false }
