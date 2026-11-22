class Querydeck < Formula
  desc "Self-hosted web IDE for SQL, Redis, and other data stores"
  homepage "https://github.com/bunnyzr/querydeck"
  version "0.1.1"
  license "MIT"

  depends_on macos: :ventura

  on_arm do
    url "https://github.com/bunnyzr/querydeck/releases/download/v#{version}/querydeck_#{version}_darwin_arm64.tar.gz"
    sha256 "0496bf8908bfe44a36b4c2f9998881e5798a394acafada28c971e1ba27862203"
  end

  on_intel do
    url "https://github.com/bunnyzr/querydeck/releases/download/v#{version}/querydeck_#{version}_darwin_amd64.tar.gz"
    sha256 "c510ff3c521ef3c6b7ef73fd80d7b8f33bcb72a3887337b1e190b9b03778cb3a"
  end

  def install
    bin.install "querydeck"
  end

  def post_install
    (var/"querydeck").mkpath
    (var/"querydeck").chmod 0700
    (var/"log").mkpath
  end

  service do
    run [opt_bin/"querydeck", "--data-dir", var/"querydeck"]
    keep_alive true
    working_dir var/"querydeck"
    log_path var/"log/querydeck.log"
    error_log_path var/"log/querydeck.log"
  end

  def caveats
    <<~EOS
      QueryDeck listens on http://127.0.0.1:8080 by default.

      Start it as a background service:
        brew services start querydeck

      Or run it in the foreground:
        querydeck --data-dir #{var}/querydeck

      The first visit creates a passwordless administrator. Set a password in
      Settings before exposing the instance. Registration is open, so use a
      trusted network or an authenticating reverse proxy.
    EOS
  end

  test do
    assert_match "querydeck #{version}", shell_output("#{bin}/querydeck --version")
  end
end
