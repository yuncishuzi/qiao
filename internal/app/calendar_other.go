//go:build !darwin

package app

// No EventKit here: calendarNative stays nil, calendarAgentEnv serves nothing,
// and the calendar plugin never registers its tools.
