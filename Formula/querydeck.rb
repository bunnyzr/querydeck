class Querydeck < Formula
  desc "Self-hosted web IDE for SQL, Redis, and other data stores"
  homepage "https://github.com/bunnyzr/querydeck"
  version "0.1.2"
  license "MIT"

  depends_on macos: :ventura

  on_arm do
    url "https://github.com/bunnyzr/querydeck/releases/download/v#{version}/querydeck_#{version}_darwin_arm64.tar.gz"
    sha256 "0842b0a6cdbce1fd459a6723ef779aac1e55f04814b02762734a8d6ede412a42"
  end

  on_intel do
    url "https://github.com/bunnyzr/querydeck/releases/download/v#{version}/querydeck_#{version}_darwin_amd64.tar.gz"
    sha256 "41086609e83414079a87e87fe980ced7d07e5d64923e7c85564450d626586ee6"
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
