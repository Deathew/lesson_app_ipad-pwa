#!/usr/bin/env python3
"""Migrate the existing Drive-backed state and synced images to Supabase."""

import argparse
import getpass
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_STATE_FILE = PROJECT_ROOT.parent / "classroom-app-data.json"
IMAGE_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,80}$")
CLASS_KEY_RE = re.compile(r"^S[1-6]-(AB|CDE)$")


class SupabaseAPI:
    def __init__(self, project_url, anon_key, access_token=None):
        self.project_url = project_url.rstrip("/")
        self.anon_key = anon_key
        self.access_token = access_token

    def request(self, path, method="GET", body=None, content_type="application/json", extra_headers=None):
        headers = {
            "apikey": self.anon_key,
            "Authorization": f"Bearer {self.access_token}" if self.access_token else f"Bearer {self.anon_key}",
        }
        if content_type:
            headers["Content-Type"] = content_type
        if extra_headers:
            headers.update(extra_headers)
        data = body
        if isinstance(body, (dict, list)):
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(
            self.project_url + path, data=data, headers=headers, method=method
        )
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                payload = response.read()
                return json.loads(payload) if payload else None
        except urllib.error.HTTPError as error:
            detail = error.read().decode("utf-8", errors="replace")
            raise RuntimeError(f"{method} {path}: HTTP {error.code}: {detail}") from error
        except urllib.error.URLError as error:
            raise RuntimeError(f"{method} {path}: {error.reason}") from error


def main():
    parser = argparse.ArgumentParser(
        description="Copy existing classroom JSON and synced question images to Supabase."
    )
    parser.add_argument("--project-url", default=os.environ.get("SUPABASE_URL"))
    parser.add_argument("--anon-key", default=os.environ.get("SUPABASE_ANON_KEY"))
    parser.add_argument("--state-file", type=Path, default=DEFAULT_STATE_FILE)
    parser.add_argument(
        "--images-dir",
        type=Path,
        help="Defaults to classroom-question-images beside the state file.",
    )
    args = parser.parse_args()
    if not args.project_url or not args.anon_key:
        parser.error("Provide --project-url and --anon-key (or SUPABASE_URL and SUPABASE_ANON_KEY).")
    if not args.state_file.is_file():
        parser.error(f"State file not found: {args.state_file}")

    images_dir = args.images_dir or args.state_file.parent / "classroom-question-images"
    email = input("Authorized Supabase teacher email: ").strip()
    password = getpass.getpass("Supabase teacher password: ")
    auth_api = SupabaseAPI(args.project_url, args.anon_key)
    auth_data = auth_api.request(
        "/auth/v1/token?grant_type=password",
        method="POST",
        body={"email": email, "password": password},
    )
    token = auth_data.get("access_token") if isinstance(auth_data, dict) else None
    if not token:
        raise RuntimeError("Supabase login returned no access token.")
    api = SupabaseAPI(args.project_url, args.anon_key, token)

    with args.state_file.open(encoding="utf-8") as file:
        source_state = json.load(file)
    rows = api.request(
        "/rest/v1/classroom_state?select=revision,initialized&id=eq.1"
    )
    if not rows:
        raise RuntimeError("Supabase classroom_state row is missing; run supabase/schema.sql first.")
    remote_state = rows[0]
    if remote_state.get("initialized"):
        raise RuntimeError("Supabase already has classroom data; migration stopped to avoid overwriting it.")

    copied = skipped = 0
    if images_dir.is_dir():
        for metadata_path in sorted(images_dir.glob("*.json")):
            image_id = metadata_path.stem
            if not IMAGE_ID_RE.fullmatch(image_id):
                skipped += 1
                continue
            with metadata_path.open(encoding="utf-8") as file:
                metadata = json.load(file)
            class_key = str(metadata.get("classKey", ""))
            blob_path = images_dir / f"{image_id}.blob"
            if (
                metadata.get("deleted")
                or metadata.get("syncDisabled")
                or not CLASS_KEY_RE.fullmatch(class_key)
                or not blob_path.is_file()
            ):
                skipped += 1
                continue

            row = {
                "id": image_id,
                "class_key": class_key,
                "name": metadata.get("name", "題目圖片"),
                "mime_type": metadata.get("mimeType", "application/octet-stream"),
                "created_at": int(metadata.get("createdAt", 0) or 0),
                "modified_at": int(metadata.get("modifiedAt", 0) or 0),
                "strokes": metadata.get("strokes", []),
                "deleted": False,
                "sync_disabled": False,
                "converted_from_heic": bool(metadata.get("convertedFromHeic")),
            }
            api.request(
                "/rest/v1/question_images?on_conflict=id",
                method="POST",
                body=[row],
                extra_headers={"Prefer": "resolution=merge-duplicates,return=minimal"},
            )
            object_path = urllib.parse.quote(image_id, safe="._-")
            api.request(
                f"/storage/v1/object/question-images/{object_path}",
                method="POST",
                body=blob_path.read_bytes(),
                content_type=row["mime_type"],
                extra_headers={"x-upsert": "true"},
            )
            copied += 1
            print(f"Uploaded image {copied} ({class_key}).")

    api.request(
        "/rest/v1/rpc/save_classroom_state",
        method="POST",
        body={
            "p_expected_revision": int(remote_state.get("revision", 0)),
            "p_app_state": source_state.get("appState"),
            "p_homework_data": source_state.get("homeworkData"),
        },
    )
    print(f"Migration complete: classroom data uploaded; {copied} image(s) copied, {skipped} skipped.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError) as error:
        print(f"Migration failed: {error}", file=sys.stderr)
        sys.exit(1)
