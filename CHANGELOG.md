# Changelog

## Unreleased

- MI-110: script API. Any script with MI's password can list sessions and type text (with or without Enter), Enter or Escape into one by id or name, on each Mac's own server. On by default; `PUT /api/config/script-api` turns it off. The list takes a `q` search (contains or close, case and accents ignored, best first) and shows each session's Mac; `raw: true` on send types like the keyboard even while the agent is busy. See the README.
