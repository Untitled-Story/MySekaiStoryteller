use http::header::{
    ACCEPT_RANGES, ACCESS_CONTROL_ALLOW_HEADERS, ACCESS_CONTROL_ALLOW_METHODS,
    ACCESS_CONTROL_ALLOW_ORIGIN, ACCESS_CONTROL_EXPOSE_HEADERS, CONTENT_LENGTH, CONTENT_RANGE,
    CONTENT_TYPE, ORIGIN, RANGE, VARY,
};
use percent_encoding::percent_decode_str;
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};
use tauri::{
    http::{Method, Request, Response, StatusCode},
    Runtime, UriSchemeContext,
};

fn decode_request_path(request: &Request<Vec<u8>>) -> Option<PathBuf> {
    decode_uri_path(request.uri().host(), request.uri().path())
}

fn decode_uri_path(host: Option<&str>, raw_path: &str) -> Option<PathBuf> {
    if matches!(host, Some(host) if host != "load-file" && host != "localhost") {
        return None;
    }
    if raw_path.is_empty() || raw_path == "/" {
        return None;
    }

    let decoded = percent_decode_str(raw_path).decode_utf8().ok()?;
    let normalized = normalize_decoded_path(decoded.as_ref());

    if normalized.is_empty() {
        return None;
    }

    Some(PathBuf::from(normalized))
}

#[cfg(target_os = "windows")]
fn normalize_decoded_path(decoded_path: &str) -> String {
    decoded_path
        .trim_start_matches('/')
        .trim_start_matches('\\')
        .to_string()
}

#[cfg(not(target_os = "windows"))]
fn normalize_decoded_path(decoded_path: &str) -> String {
    if decoded_path.starts_with("//") {
        decoded_path[1..].to_string()
    } else {
        decoded_path.to_string()
    }
}

fn response_origin(request: &Request<Vec<u8>>) -> &str {
    request
        .headers()
        .get(ORIGIN)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("*")
}

fn build_response(request: &Request<Vec<u8>>) -> http::response::Builder {
    Response::builder()
        .header(ACCESS_CONTROL_ALLOW_ORIGIN, response_origin(request))
        .header(ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
        .header(ACCESS_CONTROL_ALLOW_HEADERS, "*")
        .header(
            ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Type, Content-Length, Accept-Ranges, Content-Range",
        )
        .header(VARY, "Origin")
}

/// Longest slice of a file answered to a single range request. Players ask for `bytes=0-` and then
/// issue follow-up ranges, so a partial answer keeps a large video out of memory.
const MAX_RANGE_RESPONSE_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Debug, PartialEq, Eq)]
enum RangeRequest {
    /// No usable `Range` header: answer with the whole file.
    Whole,
    /// Inclusive byte offsets inside the file.
    Slice {
        start: u64,
        end: u64,
    },
    Unsatisfiable,
}

/// Parses a single `bytes=` range. Anything else (other units, several ranges, malformed input) is
/// ignored, which HTTP allows, and the whole file is served.
fn parse_range(header: Option<&str>, length: u64) -> RangeRequest {
    // Nothing to slice in an empty file; answer it like any other whole file.
    if length == 0 {
        return RangeRequest::Whole;
    }
    let Some(spec) = header.and_then(|value| value.trim().strip_prefix("bytes=")) else {
        return RangeRequest::Whole;
    };
    if spec.contains(',') {
        return RangeRequest::Whole;
    }
    let Some((first, last)) = spec.trim().split_once('-') else {
        return RangeRequest::Whole;
    };

    let (start, end) = if first.is_empty() {
        // `bytes=-N`: the last N bytes.
        let Ok(suffix) = last.parse::<u64>() else {
            return RangeRequest::Whole;
        };
        if suffix == 0 {
            return RangeRequest::Unsatisfiable;
        }
        (length.saturating_sub(suffix), length - 1)
    } else {
        let Ok(start) = first.parse::<u64>() else {
            return RangeRequest::Whole;
        };
        let end = if last.is_empty() {
            u64::MAX
        } else {
            match last.parse::<u64>() {
                Ok(end) => end,
                Err(_) => return RangeRequest::Whole,
            }
        };
        if end < start {
            return RangeRequest::Whole;
        }
        if start >= length {
            return RangeRequest::Unsatisfiable;
        }
        (start, end.min(length - 1))
    };

    RangeRequest::Slice {
        start,
        end: end.min(start + MAX_RANGE_RESPONSE_BYTES - 1),
    }
}

fn build_file_response(
    request: &Request<Vec<u8>>,
    path: &Path,
) -> std::io::Result<Response<Vec<u8>>> {
    let mut file = File::open(path)?;
    let length = file.metadata()?.len();
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let is_head = request.method() == Method::HEAD;
    let range_header = request
        .headers()
        .get(RANGE)
        .and_then(|value| value.to_str().ok());

    let (status, start, end) = match parse_range(range_header, length) {
        RangeRequest::Whole => (StatusCode::OK, 0, length.saturating_sub(1)),
        RangeRequest::Slice { start, end } => (StatusCode::PARTIAL_CONTENT, start, end),
        RangeRequest::Unsatisfiable => {
            return Ok(build_response(request)
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(CONTENT_RANGE, format!("bytes */{length}"))
                .header(CONTENT_LENGTH, "0")
                .body(Vec::new())
                .unwrap());
        }
    };
    let body_length = if length == 0 { 0 } else { end - start + 1 };

    let mut builder = build_response(request)
        .status(status)
        .header(CONTENT_TYPE, mime.as_ref())
        .header(CONTENT_LENGTH, body_length.to_string())
        .header(ACCEPT_RANGES, "bytes");
    if status == StatusCode::PARTIAL_CONTENT {
        builder = builder.header(CONTENT_RANGE, format!("bytes {start}-{end}/{length}"));
    }

    let mut body = Vec::new();
    if !is_head && body_length > 0 {
        if start > 0 {
            file.seek(SeekFrom::Start(start))?;
        }
        body.reserve_exact(body_length as usize);
        file.take(body_length).read_to_end(&mut body)?;
    }
    Ok(builder.body(body).unwrap())
}

fn build_error_response(
    request: &Request<Vec<u8>>,
    status: StatusCode,
    message: &str,
) -> Response<Vec<u8>> {
    let body = if request.method() == Method::HEAD {
        Vec::new()
    } else {
        message.as_bytes().to_vec()
    };

    build_response(request)
        .status(status)
        .header(CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(CONTENT_LENGTH, message.len().to_string())
        .body(body)
        .unwrap()
}

pub fn register_story_protocol<R: Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.register_asynchronous_uri_scheme_protocol(
        "mss",
        |_ctx: UriSchemeContext<'_, R>, request: Request<Vec<u8>>, responder| {
            std::thread::spawn(move || {
                if request.method() == Method::OPTIONS {
                    responder.respond(build_error_response(&request, StatusCode::NO_CONTENT, ""));
                    return;
                }

                let Some(path) = decode_request_path(&request) else {
                    log::warn!(
                        target: "backend::protocol",
                        "asset.request rejected method={} reason=invalid_path",
                        request.method()
                    );
                    responder.respond(build_error_response(
                        &request,
                        StatusCode::BAD_REQUEST,
                        "Missing file path",
                    ));
                    return;
                };

                match build_file_response(&request, &path) {
                    Ok(response) => responder.respond(response),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                        log_protocol_read_failure(&request, &path, &error);
                        responder.respond(build_error_response(
                            &request,
                            StatusCode::NOT_FOUND,
                            &format!("File not found: {}", path.display()),
                        ));
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
                        log_protocol_read_failure(&request, &path, &error);
                        responder.respond(build_error_response(
                            &request,
                            StatusCode::FORBIDDEN,
                            &format!("Permission denied: {}", path.display()),
                        ));
                    }
                    Err(error) => {
                        log_protocol_read_failure(&request, &path, &error);
                        responder.respond(build_error_response(
                            &request,
                            StatusCode::INTERNAL_SERVER_ERROR,
                            &format!("Failed to read {}: {error}", path.display()),
                        ));
                    }
                }
            });
        },
    )
}

fn log_protocol_read_failure(request: &Request<Vec<u8>>, path: &Path, error: &std::io::Error) {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("unknown");
    log::warn!(
        target: "backend::protocol",
        "asset.request failed method={} extension={} error_kind={:?} error={}",
        request.method(),
        extension,
        error.kind(),
        error
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn request(method: Method, range: Option<&str>) -> Request<Vec<u8>> {
        let mut builder = Request::builder()
            .method(method)
            .uri("mss://localhost/file");
        if let Some(range) = range {
            builder = builder.header("Range", range);
        }
        builder.body(Vec::new()).unwrap()
    }

    fn temp_file(name: &str, bytes: &[u8]) -> PathBuf {
        let dir = std::env::temp_dir().join("mss-protocol-tests");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        File::create(&path).unwrap().write_all(bytes).unwrap();
        path
    }

    #[test]
    fn parses_ranges() {
        assert_eq!(parse_range(None, 100), RangeRequest::Whole);
        assert_eq!(
            parse_range(Some("bytes=0-9"), 100),
            RangeRequest::Slice { start: 0, end: 9 }
        );
        assert_eq!(
            parse_range(Some("bytes=90-"), 100),
            RangeRequest::Slice { start: 90, end: 99 }
        );
        assert_eq!(
            parse_range(Some("bytes=-10"), 100),
            RangeRequest::Slice { start: 90, end: 99 }
        );
        assert_eq!(
            parse_range(Some("bytes=-500"), 100),
            RangeRequest::Slice { start: 0, end: 99 }
        );
        assert_eq!(
            parse_range(Some("bytes=50-5000"), 100),
            RangeRequest::Slice { start: 50, end: 99 }
        );
        assert_eq!(
            parse_range(Some("bytes=100-"), 100),
            RangeRequest::Unsatisfiable
        );
        assert_eq!(
            parse_range(Some("bytes=-0"), 100),
            RangeRequest::Unsatisfiable
        );
        assert_eq!(parse_range(Some("bytes=0-1,5-6"), 100), RangeRequest::Whole);
        assert_eq!(parse_range(Some("items=0-1"), 100), RangeRequest::Whole);
        assert_eq!(parse_range(Some("bytes=9-3"), 100), RangeRequest::Whole);
        assert_eq!(parse_range(Some("bytes=a-b"), 100), RangeRequest::Whole);
    }

    #[test]
    fn an_empty_file_is_always_served_whole() {
        assert_eq!(parse_range(Some("bytes=0-"), 0), RangeRequest::Whole);
        assert_eq!(parse_range(Some("bytes=-5"), 0), RangeRequest::Whole);
    }

    #[test]
    fn caps_an_open_ended_range() {
        let length = MAX_RANGE_RESPONSE_BYTES * 4;
        assert_eq!(
            parse_range(Some("bytes=0-"), length),
            RangeRequest::Slice {
                start: 0,
                end: MAX_RANGE_RESPONSE_BYTES - 1
            }
        );
    }

    #[test]
    fn serves_the_whole_file_without_a_range() {
        let path = temp_file("whole.txt", b"0123456789");
        let response = build_file_response(&request(Method::GET, None), &path).unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.body().as_slice(), b"0123456789");
        assert_eq!(response.headers()[CONTENT_LENGTH], "10");
    }

    #[test]
    fn serves_a_slice_with_content_range() {
        let path = temp_file("slice.txt", b"0123456789");
        let response =
            build_file_response(&request(Method::GET, Some("bytes=2-4")), &path).unwrap();
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(response.body().as_slice(), b"234");
        assert_eq!(response.headers()[CONTENT_RANGE], "bytes 2-4/10");
        assert_eq!(response.headers()[CONTENT_LENGTH], "3");
    }

    #[test]
    fn rejects_a_range_past_the_end() {
        let path = temp_file("past.txt", b"0123456789");
        let response =
            build_file_response(&request(Method::GET, Some("bytes=10-")), &path).unwrap();
        assert_eq!(response.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(response.headers()[CONTENT_RANGE], "bytes */10");
    }

    #[test]
    fn head_reports_the_length_without_a_body() {
        let path = temp_file("head.txt", b"0123456789");
        let response = build_file_response(&request(Method::HEAD, None), &path).unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert!(response.body().is_empty());
        assert_eq!(response.headers()[CONTENT_LENGTH], "10");
    }

    #[test]
    fn serves_an_empty_file() {
        let path = temp_file("empty.txt", b"");
        let response = build_file_response(&request(Method::GET, None), &path).unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert!(response.body().is_empty());
        assert_eq!(response.headers()[CONTENT_LENGTH], "0");
    }

    #[test]
    fn missing_files_report_not_found() {
        let path = std::env::temp_dir()
            .join("mss-protocol-tests")
            .join("nope.bin");
        let error = build_file_response(&request(Method::GET, None), &path).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::NotFound);
    }

    /// `cargo test --lib -- --ignored --nocapture serve_range`: answering a range of a large file.
    #[test]
    #[ignore]
    fn serve_range_request_on_large_file() {
        let dir = std::env::temp_dir().join("mss-protocol-bench");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("big.mp4");
        if !path.exists() {
            let mut file = File::create(&path).unwrap();
            let chunk = vec![7u8; 1024 * 1024];
            for _ in 0..256 {
                file.write_all(&chunk).unwrap();
            }
        }
        for (label, req) in [
            (
                "range 1 MiB of 256 MiB",
                request(Method::GET, Some("bytes=0-1048575")),
            ),
            (
                "open-ended range of 256 MiB",
                request(Method::GET, Some("bytes=0-")),
            ),
            ("HEAD", request(Method::HEAD, None)),
        ] {
            let started = std::time::Instant::now();
            let rounds = 5;
            let mut status = 0u16;
            let mut body = 0usize;
            for _ in 0..rounds {
                let response = build_file_response(&req, &path).unwrap();
                status = response.status().as_u16();
                body = response.body().len();
            }
            println!(
                "BENCH {label}: {:.1} ms/request, status {status}, body {body} bytes",
                started.elapsed().as_secs_f64() * 1000.0 / rounds as f64
            );
        }
    }
}
