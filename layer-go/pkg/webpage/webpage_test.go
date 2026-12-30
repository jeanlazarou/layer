package webpage

import (
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"io"
	"os"
	"regexp"
	"strings"
	"testing"
)

// The page must contain the interpreter that the editor runs.
// (`pnpm build:page --check`, in CI, compares the player.)
func TestPageIsUpToDate(t *testing.T) {
	want, err := os.ReadFile("../../../visual-editor/frontend/public/layer.wasm")
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`id="interpreter">([^<]+)<`).FindStringSubmatch(template)
	if m == nil {
		t.Fatal("no interpreter in the page")
	}
	unpacked, err := gzip.NewReader(base64.NewDecoder(base64.StdEncoding, strings.NewReader(m[1])))
	if err != nil {
		t.Fatal(err)
	}
	got, err := io.ReadAll(unpacked)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Error("page.html has another interpreter than public/layer.wasm: run `pnpm build:page` in visual-editor/frontend")
	}
}
