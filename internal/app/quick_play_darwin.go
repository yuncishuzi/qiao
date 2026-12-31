//go:build darwin

package app

/*
#cgo LDFLAGS: -framework CoreAudio -framework CoreFoundation
#include <CoreAudio/CoreAudio.h>
#include <dlfcn.h>
#include <pthread.h>
#include <stdlib.h>
#include <unistd.h>

// Which app a process acts for (a helper's app: the web view's audio
// process, a child like say): looked up once, -1 where the system has none.
typedef int (*qpRespFn)(pid_t);
static qpRespFn qpResp = NULL;
static pthread_once_t qpRespOnce = PTHREAD_ONCE_INIT;
static void qpRespLoad(void) { qpResp = (qpRespFn)dlsym(RTLD_DEFAULT, "responsibility_get_pid_responsible_for_pid"); }
static int qpResponsible(pid_t pid) {
	pthread_once(&qpRespOnce, qpRespLoad);
	return qpResp ? qpResp(pid) : -1;
}

// The default output is headphones: the built-in jack's headphones, or a
// Bluetooth device (most of them are worn). What plays there does not reach
// the microphone.
static int qpHeadphones(AudioObjectID dev) {
	AudioObjectPropertyAddress a = {kAudioDevicePropertyTransportType, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain};
	UInt32 t = 0, sz = sizeof t;
	if (AudioObjectGetPropertyData(dev, &a, 0, NULL, &sz, &t) == noErr &&
	    (t == kAudioDeviceTransportTypeBluetooth || t == kAudioDeviceTransportTypeBluetoothLE)) return 1;
	a.mSelector = kAudioDevicePropertyDataSource;
	a.mScope = kAudioDevicePropertyScopeOutput;
	UInt32 src = 0;
	sz = sizeof src;
	if (AudioObjectHasProperty(dev, &a) && AudioObjectGetPropertyData(dev, &a, 0, NULL, &sz, &src) == noErr && src == 'hdpn') return 1;
	return 0;
}

static int qpDefaultHeadphones(void) {
	AudioObjectPropertyAddress a = {kAudioHardwarePropertyDefaultOutputDevice, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain};
	AudioObjectID dev = kAudioObjectUnknown;
	UInt32 sz = sizeof dev;
	return AudioObjectGetPropertyData(kAudioObjectSystemObject, &a, 0, NULL, &sz, &dev) == noErr && dev != kAudioObjectUnknown && qpHeadphones(dev);
}

// 1: a process other than self (and the helpers acting for it) has sound
// output running now, the default output not headphones; 0: none, or
// headphones; -1: cannot tell (no process list before macOS 14.2).
// Output running is not sound heard: a player paused with its output kept
// open counts, and a USB headset or a virtual device is taken as speakers.
static int qpOthersPlaying(pid_t self) {
	if (qpDefaultHeadphones()) return 0;
	AudioObjectPropertyAddress a = {kAudioHardwarePropertyProcessObjectList, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain};
	UInt32 sz = 0;
	if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &a, 0, NULL, &sz) != noErr) return -1;
	UInt32 n = sz / sizeof(AudioObjectID);
	if (n == 0) return 0;
	AudioObjectID *ids = malloc(sz);
	if (!ids) return -1;
	if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &a, 0, NULL, &sz, ids) != noErr) { free(ids); return -1; }
	n = sz / sizeof(AudioObjectID);
	int found = 0;
	for (UInt32 i = 0; i < n && !found; i++) {
		AudioObjectPropertyAddress p = {kAudioProcessPropertyIsRunningOutput, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain};
		UInt32 out = 0, s = sizeof out;
		if (AudioObjectGetPropertyData(ids[i], &p, 0, NULL, &s, &out) != noErr || !out) continue;
		pid_t pid = 0;
		p.mSelector = kAudioProcessPropertyPID;
		s = sizeof pid;
		if (AudioObjectGetPropertyData(ids[i], &p, 0, NULL, &s, &pid) != noErr || pid <= 0) continue;
		if (pid == self || qpResponsible(pid) == self) continue;
		found = 1;
	}
	free(ids);
	return found;
}
*/
import "C"

import "os"

// quickOthersPlayingNow: another app has its sound output running now, to
// what is taken as speakers (a video, music, the other side of a call) —
// an output open, not sound known to be heard (quickAudioFrame.Others);
// unknown on systems without the process list (before macOS 14.2): false.
func quickOthersPlayingNow() bool { return quickOthersState() == 1 }

// quickOthersState: 1 playing, 0 not, -1 cannot tell.
func quickOthersState() int { return quickOthersStateFor(os.Getpid()) }

// quickOthersStateFor: as quickOthersState, as if self were this process (it and
// what acts for it not counted).
func quickOthersStateFor(self int) int { return int(C.qpOthersPlaying(C.pid_t(self))) }

// quickOutputHeadphones: the default output is headphones.
func quickOutputHeadphones() bool { return C.qpDefaultHeadphones() != 0 }
