package cli_test

// WebSocket / SSE request files: the CLI must report them SKIPPED, never
// connect, never hang, and not fail the run because of them.

import (
	"bytes"
	"context"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestStreamingRequestsSkipped(t *testing.T) {
	bin := buildBinary(t)
	// A listener that would hang any client that connected: counts connections.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	var conns atomic.Int32
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			conns.Add(1)
			_ = c // never answer
		}
	}()
	addr := ln.Addr().String()
	dir := t.TempDir()
	api := filepath.Join(dir, "api")
	if err := os.MkdirAll(api, 0o755); err != nil {
		t.Fatal(err)
	}
	files := map[string]string{
		"ws.json":  `{"kind":"request","version":1,"protocol":"websocket","name":"Chat socket","method":"GET","url":"ws://` + addr + `/chat","websocket":{"subprotocols":["chat.v1"]},"body":{"type":"json","content":"{}"}}`,
		"sse.json": `{"kind":"request","version":1,"protocol":"sse","name":"Events","method":"GET","url":"http://` + addr + `/events"}`,
	}
	for n, c := range files {
		if err := os.WriteFile(filepath.Join(api, n), []byte(c), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for _, format := range []string{"table", "json", "junit"} {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		cmd := exec.CommandContext(ctx, bin, "run", api, "--reporter", format, "--timeout", "60s")
		var out, errb bytes.Buffer
		cmd.Stdout, cmd.Stderr = &out, &errb
		err := cmd.Run()
		hung := ctx.Err() == context.DeadlineExceeded
		cancel()
		if hung {
			t.Fatalf("%s: CLI hung", format)
		}
		if err != nil {
			t.Fatalf("%s: exit %v (skipped requests must not fail the run)\n%s\n%s", format, err, out.String(), errb.String())
		}
		s := out.String()
		switch format {
		case "table":
			for _, want := range []string{"SKIP", "SKIPPED: WebSocket requests are not run by the CLI yet", "SKIPPED: SSE", "0 passed, 0 failed, 2 skipped, 2 total"} {
				if !strings.Contains(s, want) {
					t.Errorf("table missing %q:\n%s", want, s)
				}
			}
		case "json":
			if !strings.Contains(s, `"skipped": 2`) || !strings.Contains(s, `"skipped": true`) || !strings.Contains(s, `"method": "WS"`) {
				t.Errorf("json:\n%s", s)
			}
		case "junit":
			if !strings.Contains(s, `skipped="2"`) || !strings.Contains(s, `<skipped message="SKIPPED: SSE`) {
				t.Errorf("junit:\n%s", s)
			}
		}
	}
	if n := conns.Load(); n != 0 {
		t.Errorf("CLI connected %d times to a streaming endpoint; it must not", n)
	}
}
