//! Tiny local HTTP fixture. Tests never use an account or contact Feishu.
use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    sync::Arc,
    thread,
};

use super::auth::FeishuAuth;

pub fn serve(
    requests: usize,
    handler: impl Fn(&str) -> (u16, &'static str, Vec<u8>) + Send + Sync + 'static,
) -> FeishuAuth {
    let server = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let origin = format!("http://{}", server.local_addr().unwrap());
    let handler = Arc::new(handler);
    // Bound the fixture lifetime to the expected number of requests.
    thread::spawn(move || {
        for stream in server.incoming().take(requests) {
            let mut stream = stream.unwrap();
            let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(1)));
            let mut reader = BufReader::new(&mut stream);
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let path = line.split_whitespace().nth(1).unwrap().to_owned();
            let mut authorized = false;
            loop {
                line.clear();
                if reader.read_line(&mut line).unwrap() == 0 || line.trim().is_empty() {
                    break;
                }
                if let Some((name, value)) = line.split_once(':') {
                    authorized |= name.eq_ignore_ascii_case("authorization")
                        && value.trim() == "Bearer test-user-token";
                }
            }
            assert!(authorized);
            let (status, content_type, bytes) = handler(&path);
            write!(stream, "HTTP/1.1 {status} Response\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", bytes.len()).unwrap();
            stream.write_all(&bytes).unwrap();
        }
    });
    FeishuAuth::for_test(origin)
}
