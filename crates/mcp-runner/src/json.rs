//! Compact, 100% safe RFC 8259 JSON value parser for loopback `/api/status`
//! and `tailscale status --json` decoding with zero external crate bloat.

#[derive(Debug, Clone, PartialEq)]
pub enum JsonVal {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<JsonVal>),
    Obj(Vec<(String, JsonVal)>),
}

impl JsonVal {
    pub fn get(&self, key: &str) -> Option<&JsonVal> {
        if let JsonVal::Obj(entries) = self {
            for (k, v) in entries {
                if k == key {
                    return Some(v);
                }
            }
        }
        None
    }

    pub fn get_str(&self, key: &str) -> Option<&str> {
        match self.get(key)? {
            JsonVal::Str(s) => Some(s.as_str()),
            _ => None,
        }
    }
}

struct Parser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Parser<'a> {
    fn new(input: &'a str) -> Self {
        Self {
            bytes: input.as_bytes(),
            pos: 0,
        }
    }

    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len() {
            match self.bytes[self.pos] {
                b' ' | b'\t' | b'\r' | b'\n' => self.pos += 1,
                _ => break,
            }
        }
    }

    fn peek(&mut self) -> Option<u8> {
        self.skip_ws();
        self.bytes.get(self.pos).copied()
    }

    fn parse_value(&mut self) -> Option<JsonVal> {
        match self.peek()? {
            b'n' => self.parse_literal(b"null", JsonVal::Null),
            b't' => self.parse_literal(b"true", JsonVal::Bool(true)),
            b'f' => self.parse_literal(b"false", JsonVal::Bool(false)),
            b'"' => self.parse_string().map(JsonVal::Str),
            b'[' => self.parse_array(),
            b'{' => self.parse_object(),
            b'-' | b'0'..=b'9' => self.parse_number(),
            _ => None,
        }
    }

    fn parse_literal(&mut self, lit: &[u8], val: JsonVal) -> Option<JsonVal> {
        self.skip_ws();
        if self.bytes.get(self.pos..self.pos + lit.len()) == Some(lit) {
            self.pos += lit.len();
            Some(val)
        } else {
            None
        }
    }

    fn parse_hex4(&mut self) -> Option<u16> {
        let slice = self.bytes.get(self.pos..self.pos + 4)?;
        let s = core::str::from_utf8(slice).ok()?;
        let v = u16::from_str_radix(s, 16).ok()?;
        self.pos += 4;
        Some(v)
    }

    fn parse_string(&mut self) -> Option<String> {
        self.skip_ws();
        if self.bytes.get(self.pos) != Some(&b'"') {
            return None;
        }
        self.pos += 1;
        let mut out = String::new();
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            if b == b'"' {
                self.pos += 1;
                return Some(out);
            }
            if b == b'\\' {
                self.pos += 1;
                let esc = *self.bytes.get(self.pos)?;
                self.pos += 1;
                match esc {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'b' => out.push('\u{0008}'),
                    b'f' => out.push('\u{000c}'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'u' => {
                        let u1 = self.parse_hex4()?;
                        let code = if (0xD800..=0xDBFF).contains(&u1)
                            && self.bytes.get(self.pos..self.pos + 2) == Some(b"\\u")
                        {
                            self.pos += 2;
                            let u2 = self.parse_hex4()?;
                            0x10000 + (((u1 as u32 - 0xD800) << 10) | (u2 as u32 - 0xDC00))
                        } else {
                            u1 as u32
                        };
                        out.push(char::from_u32(code).unwrap_or('\u{FFFD}'));
                    }
                    _ => return None,
                }
            } else {
                let start = self.pos;
                while self.pos < self.bytes.len()
                    && self.bytes[self.pos] != b'"'
                    && self.bytes[self.pos] != b'\\'
                {
                    self.pos += 1;
                }
                let chunk = core::str::from_utf8(&self.bytes[start..self.pos]).ok()?;
                out.push_str(chunk);
            }
        }
        None
    }

    fn parse_number(&mut self) -> Option<JsonVal> {
        self.skip_ws();
        let start = self.pos;
        while self.pos < self.bytes.len() {
            match self.bytes[self.pos] {
                b'0'..=b'9' | b'-' | b'+' | b'.' | b'e' | b'E' => self.pos += 1,
                _ => break,
            }
        }
        let s = core::str::from_utf8(&self.bytes[start..self.pos]).ok()?;
        let n: f64 = s.parse().ok()?;
        Some(JsonVal::Num(n))
    }

    fn parse_array(&mut self) -> Option<JsonVal> {
        self.skip_ws();
        self.pos += 1; // '['
        let mut items = Vec::new();
        if self.peek()? == b']' {
            self.pos += 1;
            return Some(JsonVal::Arr(items));
        }
        loop {
            items.push(self.parse_value()?);
            match self.peek()? {
                b',' => self.pos += 1,
                b']' => {
                    self.pos += 1;
                    return Some(JsonVal::Arr(items));
                }
                _ => return None,
            }
        }
    }

    fn parse_object(&mut self) -> Option<JsonVal> {
        self.skip_ws();
        self.pos += 1; // '{'
        let mut entries = Vec::new();
        if self.peek()? == b'}' {
            self.pos += 1;
            return Some(JsonVal::Obj(entries));
        }
        loop {
            let k = self.parse_string()?;
            if self.peek()? != b':' {
                return None;
            }
            self.pos += 1;
            let v = self.parse_value()?;
            entries.push((k, v));
            match self.peek()? {
                b',' => self.pos += 1,
                b'}' => {
                    self.pos += 1;
                    return Some(JsonVal::Obj(entries));
                }
                _ => return None,
            }
        }
    }
}

pub fn parse_json(input: &str) -> Option<JsonVal> {
    let trimmed = input.trim_start_matches('\u{feff}');
    let mut p = Parser::new(trimmed);
    let val = p.parse_value()?;
    p.skip_ws();
    if p.pos == p.bytes.len() {
        Some(val)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_server_status_and_tailscale_json() {
        let raw = r#"{
            "status": "online",
            "activeWorkspace": "mcp",
            "root": "C:\\Workspace\\ComputerMCP",
            "port": 8787,
            "guiPort": 8788,
            "tunnel": { "status": "configured" }
        }"#;
        let v = parse_json(raw).expect("valid status json");
        assert_eq!(v.get_str("status"), Some("online"));
        assert_eq!(v.get_str("root"), Some(r"C:\Workspace\ComputerMCP"));
        assert_eq!(
            v.get("tunnel").and_then(|t| t.get_str("status")),
            Some("configured")
        );

        let ts = r#"{"Self":{"DNSName":"laptop-computer.tail.ts.net."}}"#;
        let tv = parse_json(ts).expect("valid tailscale json");
        assert_eq!(
            tv.get("Self").and_then(|s| s.get_str("DNSName")),
            Some("laptop-computer.tail.ts.net.")
        );
    }
}
