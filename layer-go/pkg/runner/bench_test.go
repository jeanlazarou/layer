package runner

import (
	"os"
	"strings"
	"testing"
)

// The lyric scene, as the editor runs it for every frame; and with its
// kaleidoscope layer, on top of the stack.
func benchmarkScene(b *testing.B, kaleidoscope bool) {
	src, err := os.ReadFile("../../../examples/scene_lyrics.layer")
	if err != nil {
		b.Fatal(err)
	}
	source := string(src)
	if kaleidoscope {
		source = strings.Replace(source, "6.5] blend", "6.5, kaleidoscope] blend", 1)
	}
	b.ReportAllocs()
	for n := 0; n < b.N; n++ {
		if res := Run(source, Options{Vars: map[string]interface{}{"t": 1.5}}); !res.Success {
			b.Fatal(res.Errors)
		}
	}
}

func BenchmarkScene(b *testing.B)             { benchmarkScene(b, false) }
func BenchmarkSceneKaleidoscope(b *testing.B) { benchmarkScene(b, true) }
