//go:build !(js && wasm)

package interpreter

const defaultMaxCallDepth = 100000

// Natively, a goroutine's stack grows to 1 GB, and Go stops the whole process
// beyond. A function with many nested expressions gets there before the depth
// limit, so deep recursion hops to a fresh goroutine here too (see
// limits_js.go), less often: hops are only needed for the size of the stack.
var stackHopEvery = 1000
