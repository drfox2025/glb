//! Polyglot lexical/structural symbol, outline, import & subword BM25 tokenizer
//! for JS/TS/MJS/CJS/JSX/TSX, Python, Rust, Go, Java, C/C++, and C#.

use std::collections::HashMap;

#[derive(Clone, Debug)]
pub struct SymbolDef {
    pub name: String,
    pub kind: &'static str,
    pub priority: u8,
    pub header_line_idx: usize,
    pub outline_entry: Option<String>,
}

#[derive(Clone, Debug)]
pub struct ParsedSource {
    pub lines: Vec<String>,
    pub raw_bytes: usize,
    pub symbols: Vec<SymbolDef>,
    pub exported: Vec<String>,
    pub top_level: Vec<String>,
    pub imports: Vec<String>,
    pub token_freqs: Vec<(String, u32)>,
    pub total_tokens: u32,
}

pub fn split_js_lines(content: &str) -> Vec<String> {
    content
        .split('\n')
        .map(|s| s.strip_suffix('\r').unwrap_or(s).to_string())
        .collect()
}

fn is_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_' || b == b'$'
}

fn is_ident_cont(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$'
}

fn parse_ident_at(s: &str, pos: usize) -> Option<(&str, usize)> {
    let bytes = s.as_bytes();
    if pos >= bytes.len() || !is_ident_start(bytes[pos]) {
        return None;
    }
    let mut end = pos + 1;
    while end < bytes.len() && is_ident_cont(bytes[end]) {
        end += 1;
    }
    Some((&s[pos..end], end))
}

fn skip_spaces(s: &str, mut pos: usize) -> usize {
    let bytes = s.as_bytes();
    while pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
        pos += 1;
    }
    pos
}

fn consume_kw(s: &str, pos: usize, kw: &str) -> Option<usize> {
    if !s.get(pos..)?.starts_with(kw) {
        return None;
    }
    let after = pos + kw.len();
    let bytes = s.as_bytes();
    if after < bytes.len() && is_ident_cont(bytes[after]) {
        return None;
    }
    Some(skip_spaces(s, after))
}

fn extract_paren_preview(s: &str, pos: usize, max_chars: usize) -> Option<String> {
    let p = skip_spaces(s, pos);
    let bytes = s.as_bytes();
    if p >= bytes.len() || bytes[p] != b'(' {
        return None;
    }
    let start = p + 1;
    let mut end = start;
    let mut depth = 1i32;
    while end < bytes.len() {
        match bytes[end] {
            b'(' => depth += 1,
            b')' => {
                depth -= 1;
                if depth == 0 {
                    break;
                }
            }
            _ => {}
        }
        end += 1;
    }
    let inner = s.get(start..end).unwrap_or("");
    let preview: String = inner.chars().take(max_chars).collect();
    Some(preview)
}

fn push_unique(vec: &mut Vec<String>, item: String) {
    if !vec.contains(&item) {
        vec.push(item);
    }
}

pub fn tokenize_query_terms(query: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut map: HashMap<String, u32> = HashMap::new();
    accumulate_bm25_tokens(query, &mut map);
    for k in map.into_keys() {
        out.push(k);
    }
    if out.is_empty() {
        let q = query.trim().to_ascii_lowercase();
        if !q.is_empty() {
            out.push(q);
        }
    }
    out
}

fn accumulate_bm25_tokens(text: &str, freqs: &mut HashMap<String, u32>) -> u32 {
    let bytes = text.as_bytes();
    let mut total = 0u32;
    let mut i = 0usize;
    while i < bytes.len() {
        if !is_ident_cont(bytes[i]) {
            i += 1;
            continue;
        }
        let start = i;
        i += 1;
        while i < bytes.len() && is_ident_cont(bytes[i]) {
            i += 1;
        }
        let raw_tok = &text[start..i];
        if raw_tok.len() < 2 || raw_tok.len() > 96 {
            continue;
        }
        let whole_lower = raw_tok.to_ascii_lowercase();
        *freqs.entry(whole_lower).or_insert(0) += 1;
        total += 1;

        // Emit camelCase / PascalCase / snake_case subwords when compound
        let tb = raw_tok.as_bytes();
        let mut sub_start = 0usize;
        let mut emitted_sub = false;
        for k in 1..tb.len() {
            let b_prev = tb[k - 1];
            let b_cur = tb[k];
            if b_cur == b'_' || b_cur == b'$' {
                if k > sub_start + 1 {
                    let sub = raw_tok[sub_start..k].to_ascii_lowercase();
                    *freqs.entry(sub).or_insert(0) += 1;
                    emitted_sub = true;
                }
                sub_start = k + 1;
            } else if b_prev.is_ascii_lowercase() && b_cur.is_ascii_uppercase() {
                if k > sub_start + 1 {
                    let sub = raw_tok[sub_start..k].to_ascii_lowercase();
                    *freqs.entry(sub).or_insert(0) += 1;
                    emitted_sub = true;
                }
                sub_start = k;
            }
        }
        if emitted_sub && tb.len() > sub_start + 1 && sub_start > 0 {
            let sub = raw_tok[sub_start..].to_ascii_lowercase();
            *freqs.entry(sub).or_insert(0) += 1;
        }
    }
    total
}

fn extract_imports_from_line(trimmed: &str, ext: &str, imports: &mut Vec<String>) {
    if ext == ".py" {
        if let Some(p) = consume_kw(trimmed, 0, "from") {
            let end = trimmed[p..]
                .find(|c: char| c.is_ascii_whitespace())
                .map(|d| p + d)
                .unwrap_or(trimmed.len());
            let spec = &trimmed[p..end];
            if !spec.is_empty() && trimmed[end..].contains("import ") {
                push_unique(imports, spec.to_string());
            }
        }
        return;
    }

    if trimmed.starts_with("import ") || trimmed.starts_with("import\"") || trimmed.starts_with("import'") || trimmed.starts_with("export ") {
        if let Some(from_idx) = trimmed.find(" from ") {
            let after = trimmed[from_idx + 6..].trim_start();
            if let Some(q) = after.bytes().next().filter(|&b| b == b'\'' || b == b'"') {
                if let Some(end_q) = after[1..].find(q as char) {
                    let spec = &after[1..1 + end_q];
                    if !spec.is_empty() {
                        push_unique(imports, spec.to_string());
                    }
                    return;
                }
            }
        } else if trimmed.starts_with("import") {
            let after = trimmed[6..].trim_start();
            if let Some(q) = after.bytes().next().filter(|&b| b == b'\'' || b == b'"') {
                if let Some(end_q) = after[1..].find(q as char) {
                    let spec = &after[1..1 + end_q];
                    if !spec.is_empty() {
                        push_unique(imports, spec.to_string());
                    }
                    return;
                }
            }
        }
    }

    if let Some(req_idx) = trimmed.find("require(") {
        let after = trimmed[req_idx + 8..].trim_start();
        if let Some(q) = after.bytes().next().filter(|&b| b == b'\'' || b == b'"') {
            if let Some(end_q) = after[1..].find(q as char) {
                let spec = &after[1..1 + end_q];
                if !spec.is_empty() {
                    push_unique(imports, spec.to_string());
                }
            }
        }
    }
}

fn is_reserved_control_keyword(ident: &str) -> bool {
    matches!(
        ident,
        "if" | "for" | "while" | "switch" | "catch" | "return" | "function" | "typeof" | "delete" | "await" | "yield" | "new" | "super"
    )
}

pub fn parse_source_file(content: &str, ext: &str) -> ParsedSource {
    let raw_bytes = content.len();
    let lines = split_js_lines(content);
    let mut symbols: Vec<SymbolDef> = Vec::new();
    let mut exported: Vec<String> = Vec::new();
    let mut top_level: Vec<String> = Vec::new();
    let mut imports: Vec<String> = Vec::new();
    let mut freq_map: HashMap<String, u32> = HashMap::with_capacity(256);
    let mut total_tokens: u32 = 0;

    let mut in_block_comment = false;
    let mut in_template = false;
    let mut in_py_docstring: Option<&'static str> = None;

    for (i, raw) in lines.iter().enumerate() {
        total_tokens += accumulate_bm25_tokens(raw, &mut freq_map);
        let trimmed = raw.trim();

        if ext == ".py" {
            if let Some(delim) = in_py_docstring {
                if trimmed.contains(delim) {
                    in_py_docstring = None;
                }
                continue;
            }
            if trimmed.starts_with("\"\"\"") {
                if !trimmed[3..].contains("\"\"\"") {
                    in_py_docstring = Some("\"\"\"");
                }
                continue;
            }
            if trimmed.starts_with("'''") {
                if !trimmed[3..].contains("'''") {
                    in_py_docstring = Some("'''");
                }
                continue;
            }
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            extract_imports_from_line(trimmed, ext, &mut imports);

            let indent_len = raw.len() - raw.trim_start().len();
            let mut pos = 0usize;
            if let Some(p) = consume_kw(trimmed, pos, "async") {
                pos = p;
            }
            if let Some(p) = consume_kw(trimmed, pos, "def") {
                if let Some((name, after_name)) = parse_ident_at(trimmed, p) {
                    let params = extract_paren_preview(trimmed, after_name, 80)
                        .map(|pr| format!("({})", pr))
                        .unwrap_or_default();
                    let pad = if indent_len > 0 { "  " } else { "" };
                    symbols.push(SymbolDef {
                        name: name.to_string(),
                        kind: "function",
                        priority: 0,
                        header_line_idx: i,
                        outline_entry: Some(format!("{}[def L{}] {}{}", pad, i + 1, name, params)),
                    });
                    if indent_len == 0 {
                        push_unique(&mut top_level, format!("def:{}", name));
                        if !name.starts_with('_') {
                            push_unique(&mut exported, name.to_string());
                        }
                    }
                    continue;
                }
            }
            if let Some(p) = consume_kw(trimmed, 0, "class") {
                if let Some((name, after_name)) = parse_ident_at(trimmed, p) {
                    let bases = extract_paren_preview(trimmed, after_name, 80)
                        .map(|pr| format!("({})", pr))
                        .unwrap_or_default();
                    let pad = if indent_len > 0 { "  " } else { "" };
                    symbols.push(SymbolDef {
                        name: name.to_string(),
                        kind: "class",
                        priority: 1,
                        header_line_idx: i,
                        outline_entry: Some(format!("{}[class L{}] {}{}", pad, i + 1, name, bases)),
                    });
                    if indent_len == 0 {
                        push_unique(&mut top_level, format!("class:{}", name));
                        if !name.starts_with('_') {
                            push_unique(&mut exported, name.to_string());
                        }
                    }
                    continue;
                }
            }
            if let Some((vname, after_v)) = parse_ident_at(trimmed, 0) {
                let rest = trimmed[after_v..].trim_start();
                let assign_ok = if let Some(after_eq) = rest.strip_prefix('=') {
                    !after_eq.starts_with('=')
                } else if rest.starts_with(':') {
                    if let Some(eq_idx) = rest.find('=') {
                        !rest[eq_idx + 1..].starts_with('=')
                    } else {
                        false
                    }
                } else {
                    false
                };
                if assign_ok {
                    symbols.push(SymbolDef {
                        name: vname.to_string(),
                        kind: "variable",
                        priority: 2,
                        header_line_idx: i,
                        outline_entry: None,
                    });
                }
            }
            continue;
        }

        // C-family / JS / TS / Rust / Go state machine
        if in_block_comment {
            if trimmed.contains("*/") {
                in_block_comment = false;
            }
            continue;
        }
        if in_template {
            let rb = raw.as_bytes();
            let mut c = 0usize;
            while c < rb.len() {
                if rb[c] == b'\\' {
                    c += 2;
                    continue;
                }
                if rb[c] == b'`' {
                    in_template = false;
                    break;
                }
                c += 1;
            }
            continue;
        }
        if trimmed.starts_with("/*") {
            if !trimmed.contains("*/") {
                in_block_comment = true;
            }
            continue;
        }
        let rb = raw.as_bytes();
        let mut unescaped_ticks = 0usize;
        let mut in_single = false;
        let mut in_double = false;
        let mut c = 0usize;
        while c < rb.len() {
            let ch = rb[c];
            if ch == b'\\' {
                c += 2;
                continue;
            }
            if !in_double && ch == b'\'' {
                in_single = !in_single;
            } else if !in_single && ch == b'"' {
                in_double = !in_double;
            } else if !in_single && !in_double && ch == b'/' && rb.get(c + 1) == Some(&b'/') {
                break;
            } else if !in_single && !in_double && ch == b'/' && rb.get(c + 1) == Some(&b'*') {
                if let Some(rel_close) = raw[c + 2..].find("*/") {
                    c = c + 2 + rel_close + 2;
                    continue;
                } else {
                    in_block_comment = true;
                    break;
                }
            } else if !in_single && !in_double && ch == b'`' {
                unescaped_ticks += 1;
            }
            c += 1;
        }
        if unescaped_ticks % 2 == 1 {
            in_template = true;
        }
        if trimmed.is_empty()
            || trimmed.starts_with("//")
            || trimmed.starts_with("/*")
            || trimmed.starts_with('*')
            || trimmed.starts_with('#')
        {
            continue;
        }

        extract_imports_from_line(trimmed, ext, &mut imports);

        let is_top_level = raw.bytes().next().map(|b| !b.is_ascii_whitespace()).unwrap_or(false)
            || trimmed.starts_with("export ");

        // Named export list: export { foo, bar as baz }
        if let Some(p_exp) = consume_kw(trimmed, 0, "export") {
            if trimmed.as_bytes().get(p_exp) == Some(&b'{') {
                if let Some(end_b) = trimmed[p_exp + 1..].find('}') {
                    for part in trimmed[p_exp + 1..p_exp + 1 + end_b].split(',') {
                        let clean = part.trim();
                        if clean.is_empty() {
                            continue;
                        }
                        if let Some(as_idx) = clean.find(" as ") {
                            let alias = clean[as_idx + 4..].trim();
                            if !alias.is_empty() {
                                push_unique(&mut exported, alias.to_string());
                            }
                        } else if let Some(first) = clean.split_whitespace().next() {
                            push_unique(&mut exported, first.to_string());
                        }
                    }
                }
                continue;
            }
        }

        let mut pos = 0usize;
        let mut has_export = false;
        let mut has_pub = false;
        if let Some(p) = consume_kw(trimmed, pos, "export") {
            has_export = true;
            pos = p;
        }
        if let Some(p) = consume_kw(trimmed, pos, "default") {
            pos = p;
        }
        if trimmed[pos..].starts_with("pub") {
            let after_pub = pos + 3;
            if trimmed.as_bytes().get(after_pub) == Some(&b'(') {
                if let Some(close_p) = trimmed[after_pub..].find(')') {
                    has_pub = true;
                    pos = skip_spaces(trimmed, after_pub + close_p + 1);
                }
            } else if let Some(p) = consume_kw(trimmed, pos, "pub") {
                has_pub = true;
                pos = p;
            }
        }
        if let Some(p) = consume_kw(trimmed, pos, "abstract") {
            pos = p;
        }
        if let Some(p) = consume_kw(trimmed, pos, "async") {
            pos = p;
        }

        // 1. JS/TS function / generator function*
        if let Some(mut p_fn) = consume_kw(trimmed, pos, "function") {
            if trimmed.as_bytes().get(p_fn) == Some(&b'*') {
                p_fn = skip_spaces(trimmed, p_fn + 1);
            }
            if let Some((name, after_name)) = parse_ident_at(trimmed, p_fn) {
                let params = extract_paren_preview(trimmed, after_name, 60).unwrap_or_default();
                let tag = if has_export { "export fn" } else { "fn" };
                symbols.push(SymbolDef {
                    name: name.to_string(),
                    kind: "function",
                    priority: 0,
                    header_line_idx: i,
                    outline_entry: Some(format!("[{} L{}] {}({})", tag, i + 1, name, params)),
                });
                if is_top_level {
                    push_unique(&mut top_level, format!("fn:{}", name));
                    if has_export {
                        push_unique(&mut exported, name.to_string());
                    }
                }
                continue;
            }
        }

        // 2. class / interface / type / enum / struct / trait
        let mut matched_type_kw: Option<(&'static str, &'static str, u8, usize)> = None;
        for (kw, sym_kind, prio) in [
            ("class", "class", 1u8),
            ("interface", "type", 2u8),
            ("type", "type", 2u8),
            ("enum", "type", 2u8),
            ("struct", "type", 2u8),
            ("trait", "type", 2u8),
        ] {
            if let Some(p_after) = consume_kw(trimmed, pos, kw) {
                matched_type_kw = Some((kw, sym_kind, prio, p_after));
                break;
            }
        }
        if let Some((kw, sym_kind, prio, p_after)) = matched_type_kw {
            if let Some((name, _)) = parse_ident_at(trimmed, p_after) {
                let prefix = if has_export { "export " } else { "" };
                symbols.push(SymbolDef {
                    name: name.to_string(),
                    kind: sym_kind,
                    priority: prio,
                    header_line_idx: i,
                    outline_entry: Some(format!("[{}{} L{}] {}", prefix, kw, i + 1, name)),
                });
                if is_top_level {
                    push_unique(&mut top_level, format!("{}:{}", kw, name));
                    if has_export || has_pub {
                        push_unique(&mut exported, name.to_string());
                    }
                }
                continue;
            }
        }

        // 3. Rust `fn` or Go `func`
        let fn_kw = if let Some(p_after) = consume_kw(trimmed, pos, "fn") {
            Some(("fn", p_after))
        } else {
            consume_kw(trimmed, pos, "func").map(|p_after| ("func", p_after))
        };
        if let Some((kw, mut p_after)) = fn_kw {
            // Go method receiver: func (s *Server) Handle(...)
            if kw == "func" && trimmed.as_bytes().get(p_after) == Some(&b'(') {
                if let Some(close_r) = trimmed[p_after..].find(')') {
                    p_after = skip_spaces(trimmed, p_after + close_r + 1);
                }
            }
            if let Some((name, after_name)) = parse_ident_at(trimmed, p_after) {
                let params = extract_paren_preview(trimmed, after_name, 60).unwrap_or_default();
                symbols.push(SymbolDef {
                    name: name.to_string(),
                    kind: "function",
                    priority: 3,
                    header_line_idx: i,
                    outline_entry: Some(format!("[{} L{}] {}({})", kw, i + 1, name, params)),
                });
                if is_top_level {
                    push_unique(&mut top_level, format!("fn:{}", name));
                    let go_exp = kw == "func" && name.bytes().next().map(|b| b.is_ascii_uppercase()).unwrap_or(false);
                    if has_pub || go_exp {
                        push_unique(&mut exported, name.to_string());
                    }
                }
                continue;
            }
        }

        // 4. const / let / var (including arrow functions)
        let mut matched_var_kw: Option<(&'static str, usize)> = None;
        for kw in ["const", "let", "var"] {
            if let Some(p_after) = consume_kw(trimmed, pos, kw) {
                matched_var_kw = Some((kw, p_after));
                break;
            }
        }
        if let Some((kw, p_after)) = matched_var_kw {
            if let Some((name, after_name)) = parse_ident_at(trimmed, p_after) {
                let rest = trimmed[after_name..].trim_start();
                let eq_pos = if rest.starts_with('=') && !rest.starts_with("==") {
                    Some(0usize)
                } else if rest.starts_with(':') {
                    rest.find('=').filter(|&idx| !rest[idx + 1..].starts_with('='))
                } else {
                    None
                };
                let is_arrow = eq_pos.map(|idx| rest[idx + 1..].contains("=>")).unwrap_or(false);
                let outline_entry = if is_arrow {
                    let tag = if has_export { "export const=>" } else { "const=>" };
                    Some(format!("[{} L{}] {}", tag, i + 1, name))
                } else if has_export {
                    Some(format!("[export {} L{}] {}", kw, i + 1, name))
                } else {
                    None
                };
                if eq_pos.is_some() || has_export {
                    symbols.push(SymbolDef {
                        name: name.to_string(),
                        kind: "variable",
                        priority: 4,
                        header_line_idx: i,
                        outline_entry,
                    });
                }
                if is_top_level && has_export {
                    push_unique(&mut top_level, format!("const:{}", name));
                    push_unique(&mut exported, name.to_string());
                }
                continue;
            }
        }

        // 5. Class / object method declaration: `[modifiers...] methodName(...) {`
        let mut mpos = 0usize;
        loop {
            let mut advanced = false;
            for mkw in [
                "public", "private", "protected", "static", "async", "get", "set", "override", "readonly",
            ] {
                if let Some(next_p) = consume_kw(trimmed, mpos, mkw) {
                    mpos = next_p;
                    advanced = true;
                    break;
                }
            }
            if !advanced {
                break;
            }
        }
        if let Some((mname, after_m)) = parse_ident_at(trimmed, mpos) {
            if !is_reserved_control_keyword(mname) {
                let rest = trimmed[after_m..].trim_start();
                if rest.starts_with('(') && rest.contains('{') && !rest[..rest.find('{').unwrap_or(0)].contains(';') {
                    symbols.push(SymbolDef {
                        name: mname.to_string(),
                        kind: "method",
                        priority: 5,
                        header_line_idx: i,
                        outline_entry: None,
                    });
                }
            }
        }
    }

    let mut token_freqs: Vec<(String, u32)> = freq_map.into_iter().collect();
    token_freqs.sort_unstable_by(|a, b| a.0.cmp(&b.0));

    ParsedSource {
        lines,
        raw_bytes,
        symbols,
        exported,
        top_level,
        imports,
        token_freqs,
        total_tokens,
    }
}

pub fn compute_symbol_span(lines: &[String], header_idx: usize, ext: &str) -> (usize, usize) {
    let mut start_idx = header_idx;
    while start_idx > 0 {
        let prev = lines[start_idx - 1].trim();
        if prev.starts_with('@')
            || prev.starts_with("//")
            || prev.starts_with("/*")
            || prev.starts_with('*')
            || prev.starts_with('#')
        {
            start_idx -= 1;
        } else {
            break;
        }
    }
    let end_idx = if ext == ".py" {
        extract_python_symbol_end(lines, header_idx)
    } else {
        extract_brace_symbol_end(lines, header_idx)
    };
    (start_idx, end_idx)
}

fn extract_python_symbol_end(lines: &[String], start_idx: usize) -> usize {
    let start_line = &lines[start_idx];
    let base_indent = start_line.len() - start_line.trim_start().len();
    let mut paren_depth: i32 = 0;
    let mut header_ended = false;
    let mut last_content_line = start_idx;

    for (i, raw) in lines.iter().enumerate().skip(start_idx) {
        let trimmed = raw.trim();
        if !header_ended {
            for &ch in raw.as_bytes() {
                if ch == b'#' {
                    break;
                }
                if ch == b'(' || ch == b'[' || ch == b'{' {
                    paren_depth += 1;
                } else if ch == b')' || ch == b']' || ch == b'}' {
                    paren_depth = (paren_depth - 1).max(0);
                }
            }
            let without_comment = trimmed.split('#').next().unwrap_or("").trim_end();
            if paren_depth == 0 && (without_comment.ends_with(':') || i == start_idx) {
                header_ended = true;
            }
            last_content_line = i;
            continue;
        }
        if trimmed.is_empty() {
            continue;
        }
        let indent = raw.len() - raw.trim_start().len();
        if indent <= base_indent && !trimmed.starts_with('#') {
            break;
        }
        if indent > base_indent {
            last_content_line = i;
        }
    }
    last_content_line
}

fn extract_brace_symbol_end(lines: &[String], start_idx: usize) -> usize {
    let mut brace_depth: i32 = 0;
    let mut paren_depth: i32 = 0;
    let mut saw_open_brace = false;
    let mut in_string: Option<u8> = None;
    let mut in_block_comment = false;

    for (i, line) in lines.iter().enumerate().skip(start_idx) {
        let bytes = line.as_bytes();
        let mut in_regex = false;
        let mut in_regex_class = false;
        let mut prev_tok: u8 = b'{';
        let mut c = 0usize;
        while c < bytes.len() {
            let ch = bytes[c];
            let next = bytes.get(c + 1).copied();
            if in_block_comment {
                if ch == b'*' && next == Some(b'/') {
                    in_block_comment = false;
                    c += 2;
                    continue;
                }
                c += 1;
                continue;
            }
            if let Some(q) = in_string {
                if ch == b'\\' {
                    c += 2;
                    continue;
                }
                if ch == q {
                    in_string = None;
                }
                c += 1;
                continue;
            }
            if in_regex {
                if ch == b'\\' {
                    c += 2;
                    continue;
                }
                if ch == b'[' {
                    in_regex_class = true;
                } else if ch == b']' {
                    in_regex_class = false;
                } else if ch == b'/' && !in_regex_class {
                    in_regex = false;
                    prev_tok = b'/';
                }
                c += 1;
                continue;
            }
            if ch == b'/' && next == Some(b'/') {
                break;
            }
            if ch == b'/' && next == Some(b'*') {
                in_block_comment = true;
                c += 2;
                continue;
            }
            if ch == b'/'
                && next != Some(b'/')
                && next != Some(b'*')
                && b"=(,[!:;&|?{}~+-*%^<>".contains(&prev_tok)
            {
                in_regex = true;
                in_regex_class = false;
                c += 1;
                continue;
            }
            if ch == b'\'' || ch == b'"' || ch == b'`' {
                in_string = Some(ch);
                prev_tok = ch;
                c += 1;
                continue;
            }
            if !ch.is_ascii_whitespace() {
                prev_tok = ch;
            }
            if ch == b'(' || ch == b'[' {
                paren_depth += 1;
            } else if ch == b')' || ch == b']' {
                paren_depth = (paren_depth - 1).max(0);
            } else if ch == b'{' {
                brace_depth += 1;
                saw_open_brace = true;
            } else if ch == b'}' {
                brace_depth = (brace_depth - 1).max(0);
                if saw_open_brace && brace_depth == 0 && paren_depth == 0 {
                    return i;
                }
            } else if ch == b';' && !saw_open_brace && paren_depth == 0 {
                return i;
            }
            c += 1;
        }
    }
    (lines.len().saturating_sub(1)).min(start_idx + 50)
}

pub fn format_file_outline(parsed: &ParsedSource, display_path: &str) -> String {
    let entries: Vec<&str> = parsed
        .symbols
        .iter()
        .filter_map(|s| s.outline_entry.as_deref())
        .collect();
    if entries.is_empty() {
        return format!("No symbols found in {} ({} lines).", display_path, parsed.lines.len());
    }
    let mut out = format!(
        "Symbols in {} ({} lines, {} symbols):",
        display_path,
        parsed.lines.len(),
        entries.len()
    );
    for s in entries.iter().take(160) {
        out.push_str("\n  - ");
        out.push_str(s);
    }
    out
}
