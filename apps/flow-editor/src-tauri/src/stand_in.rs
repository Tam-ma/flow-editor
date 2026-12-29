//! What the tests' stand-ins for a server share.

use std::io::Read;
use std::net::TcpStream;

/// A request with its body, which may come in parts. A server that answers and closes with some of
/// it unread resets the connection on Windows, and then its answer is lost.
pub fn whole(stream: &mut TcpStream) -> String {
    let (mut got, mut buf) = (vec![], [0u8; 8192]);
    loop {
        let n = stream.read(&mut buf).unwrap_or(0);
        got.extend_from_slice(&buf[..n]);
        let text = String::from_utf8_lossy(&got).into_owned();
        let length = |head: &str| {
            let mut lines = head.lines().filter_map(|l| l.split_once(':'));
            let of = lines.find(|(name, _)| name.eq_ignore_ascii_case("content-length"));
            of.map_or(0, |(_, n)| n.trim().parse::<usize>().unwrap())
        };
        let has = |(head, body): (&str, &str)| body.len() >= length(head);
        if n == 0 || text.split_once("\r\n\r\n").is_some_and(has) {
            return text;
        }
    }
}

#[test]
fn reads_a_body_that_comes_after_its_head() {
    use std::io::Write;
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    let sends = std::thread::spawn(move || {
        let mut to = TcpStream::connect(at).unwrap();
        for part in ["POST / HTTP/1.1\r\nContent-Length: 6\r\n\r\n", "one", "two"] {
            to.write_all(part.as_bytes()).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        to
    });
    let (mut stream, _) = listener.accept().unwrap();
    assert!(whole(&mut stream).ends_with("\r\n\r\nonetwo"));
    sends.join().unwrap();
}
