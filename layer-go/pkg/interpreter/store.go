package interpreter

// The in-memory store behind data.get/data.set (localStorage, declared by
// each build of the data layer) lives as long as the process: the browser
// page, or a test binary.

// ResetStorage empties the store. Tests that run several programs call it
// to keep them independent.
func ResetStorage() {
	localStorage = make(map[string]interface{})
}

// KeepStore snapshots the store and returns a function that puts it back,
// for preview runs: one that sets keys would otherwise change what later
// runs read.
func KeepStore() (restore func()) {
	saved := make(map[string]interface{}, len(localStorage))
	for k, v := range localStorage {
		saved[k] = v // values are immutable
	}
	return func() { localStorage = saved }
}
