package auth

import "testing"

func TestValidateUsername(t *testing.T) {
	valid := []string{"admin", "ada.lovelace", "user_1", "a-b-c"}
	for _, username := range valid {
		if err := ValidateUsername(username); err != nil {
			t.Errorf("expected %q to be valid: %v", username, err)
		}
	}

	invalid := []string{"", "ab", "has space", "bad!name", "-leading", "trailing-", "ümlaut"}
	for _, username := range invalid {
		if err := ValidateUsername(username); err == nil {
			t.Errorf("expected %q to be invalid", username)
		}
	}
}

func TestValidatePassword(t *testing.T) {
	if err := ValidatePassword("short"); err == nil {
		t.Fatal("expected short password to be rejected")
	}
	if err := ValidatePassword("long-enough"); err != nil {
		t.Fatal(err)
	}
}

func TestHashAndCheckPassword(t *testing.T) {
	hash, err := HashPassword("correct horse battery staple")
	if err != nil {
		t.Fatal(err)
	}

	if hash == "correct horse battery staple" {
		t.Fatal("password was not hashed")
	}
	if !CheckPassword(hash, "correct horse battery staple") {
		t.Fatal("correct password did not verify")
	}
	if CheckPassword(hash, "wrong") {
		t.Fatal("wrong password verified")
	}
}

func TestSessionTokensAreUnique(t *testing.T) {
	token1, hash1, err := NewSessionToken()
	if err != nil {
		t.Fatal(err)
	}
	token2, hash2, err := NewSessionToken()
	if err != nil {
		t.Fatal(err)
	}

	if token1 == token2 || hash1 == hash2 {
		t.Fatal("session tokens should be unique")
	}
	if token1 == hash1 {
		t.Fatal("plaintext token must differ from its stored hash")
	}
	if HashToken(token1) != hash1 {
		t.Fatal("token hash mismatch")
	}
}
