package secretbox

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestSealOpen(t *testing.T) {
	key := bytes.Repeat([]byte{7}, 32)
	box, err := New(key)
	if err != nil {
		t.Fatal(err)
	}

	sealed, err := box.Seal([]byte(`{"password":"hunter2"}`))
	if err != nil {
		t.Fatal(err)
	}

	if bytes.Contains([]byte(sealed), []byte("hunter2")) {
		t.Fatal("sealed value contains plaintext")
	}

	opened, err := box.Open(sealed)
	if err != nil {
		t.Fatal(err)
	}

	if string(opened) != `{"password":"hunter2"}` {
		t.Fatalf("unexpected plaintext %q", opened)
	}
}

func TestOpenWithWrongKeyFails(t *testing.T) {
	box, _ := New(bytes.Repeat([]byte{1}, 32))
	other, _ := New(bytes.Repeat([]byte{2}, 32))

	sealed, err := box.Seal([]byte("secret"))
	if err != nil {
		t.Fatal(err)
	}

	if _, err := other.Open(sealed); err == nil {
		t.Fatal("expected decryption with a different key to fail")
	}
}

func TestLoadKeyCreatesAndReusesFile(t *testing.T) {
	dir := t.TempDir()

	key1, source1, err := LoadKey(dir, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(key1) != 32 {
		t.Fatalf("expected 32-byte key, got %d", len(key1))
	}
	if source1 != filepath.Join(dir, "secret.key") {
		t.Fatalf("unexpected key source %q", source1)
	}

	info, err := os.Stat(source1)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("expected 0600 key permissions, got %o", info.Mode().Perm())
	}

	key2, _, err := LoadKey(dir, "")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(key1, key2) {
		t.Fatal("expected the key file to be reused")
	}
}

func TestLoadKeyFromEnvironment(t *testing.T) {
	key, source, err := LoadKey(t.TempDir(), "a-long-development-passphrase")
	if err != nil {
		t.Fatal(err)
	}
	if source != "QUERYDECK_SECRET_KEY" || len(key) != 32 {
		t.Fatalf("unexpected env key resolution: source=%q len=%d", source, len(key))
	}
}
