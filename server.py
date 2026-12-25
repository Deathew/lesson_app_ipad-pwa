#!/usr/bin/env python3
"""Private local web/API server for the iPad PWA."""

import base64
import hmac
import io
import json
import mimetypes
import os
import re
import secrets
import subprocess
import tempfile
import threading
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

APP_ROOT = Path(__file__).resolve().parent
DEFAULT_DATA_FILE = APP_ROOT.parent / "classroom-app-data.json"
DATA_FILE = Path(os.environ.get("APP_DATA_FILE", DEFAULT_DATA_FILE)).expanduser()
QUESTION_IMAGES_DIR = DATA_FILE.parent / "classroom-question-images"
PASSWORD_FILE = APP_ROOT / ".pwa-password"
USERNAME = os.environ.get("APP_USERNAME", "teacher")
PORT = int(os.environ.get("PORT", "8002"))
MAX_BODY_SIZE = 10 * 1024 * 1024
MAX_IMAGE_SIZE = 30 * 1024 * 1024
STATE_LOCK = threading.Lock()
QUESTION_IMAGES_LOCK = threading.Lock()
IMAGE_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,80}$")
CLASS_KEY_RE = re.compile(r"^S[1-6]-(AB|CDE)$")


def load_or_create_password():
    configured = os.environ.get("APP_PASSWORD")
    if configured:
        return configured
    if PASSWORD_FILE.exists():
        return PASSWORD_FILE.read_text(encoding="utf-8").strip()
    password = secrets.token_urlsafe(15)
    PASSWORD_FILE.write_text(password + "\n", encoding="utf-8")
    try:
        PASSWORD_FILE.chmod(0o600)
    except OSError:
        pass
    return password


PASSWORD = load_or_create_password()


def empty_state():
    return {
        "schemaVersion": 1,
        "initialized": False,
        "revision": 0,
        "updatedAt": None,
        "appState": None,
        "homeworkData": None,
    }


def read_state():
    if not DATA_FILE.exists():
        return empty_state()
    with DATA_FILE.open("r", encoding="utf-8") as file:
        value = json.load(file)
    if not isinstance(value, dict):
        raise ValueError("資料檔格式錯誤")
    result = empty_state()
    result.update(value)
    return result


def preserve_student_names(current_state, incoming_state):
    """Keep known names when an older/offline client posts a name-less snapshot."""
    if not isinstance(current_state, dict) or not isinstance(incoming_state, dict):
        return
    current_classes = current_state.get("classes", {})
    incoming_classes = incoming_state.get("classes", {})
    if not isinstance(current_classes, dict) or not isinstance(incoming_classes, dict):
        return

    names_by_id = {}
    names_by_class_number = {}
    logs_by_id = {}
    for class_key, current_class in current_classes.items():
        if not isinstance(current_class, dict):
            continue
        for student in current_class.get("students", []):
            if not isinstance(student, dict) or not student.get("name"):
                continue
            name = student["name"]
            student_id = student.get("id")
            number = str(student.get("number", "")).lstrip("0") or "0"
            if student_id:
                names_by_id[student_id] = name
            names_by_class_number[(class_key, number)] = name
        for log in current_class.get("logs", []):
            if isinstance(log, dict) and log.get("id") and log.get("studentName"):
                logs_by_id[log["id"]] = log["studentName"]

    for class_key, incoming_class in incoming_classes.items():
        if not isinstance(incoming_class, dict):
            continue
        for student in incoming_class.get("students", []):
            if not isinstance(student, dict):
                continue
            number = str(student.get("number", "")).lstrip("0") or "0"
            if not student.get("name"):
                student["name"] = names_by_id.get(student.get("id")) or names_by_class_number.get((class_key, number), "")
        for log in incoming_class.get("logs", []):
            if not isinstance(log, dict) or log.get("studentName"):
                continue
            log["studentName"] = logs_by_id.get(log.get("id")) or names_by_id.get(log.get("studentId"), "")

    current_exams = current_state.get("examLeaderboardImports", [])
    current_exam_names = {}
    for exam in current_exams if isinstance(current_exams, list) else []:
        for score in exam.get("scores", []) if isinstance(exam, dict) else []:
            if not isinstance(score, dict) or not score.get("name"):
                continue
            class_key = str(score.get("classKey", ""))
            number = str(score.get("normalizedNumber", score.get("studentNumber", ""))).lstrip("0") or "0"
            current_exam_names[(class_key, number)] = score["name"]
    for exam in incoming_state.get("examLeaderboardImports", []) if isinstance(incoming_state.get("examLeaderboardImports"), list) else []:
        for score in exam.get("scores", []) if isinstance(exam, dict) else []:
            if not isinstance(score, dict) or score.get("name"):
                continue
            class_key = str(score.get("classKey", ""))
            number = str(score.get("normalizedNumber", score.get("studentNumber", ""))).lstrip("0") or "0"
            name = current_exam_names.get((class_key, number))
            if name:
                score["name"] = name


def send_json(handler, status, value):
    body = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", "no-store")
    handler.end_headers()
    handler.wfile.write(body)


def image_paths(identifier):
    if not IMAGE_ID_RE.fullmatch(identifier):
        return None, None
    return (
        QUESTION_IMAGES_DIR / f"{identifier}.json",
        QUESTION_IMAGES_DIR / f"{identifier}.blob",
    )


def convert_heic_data(content):
    """Convert HEIC/HEIF bytes using macOS sips or the Pillow HEIF plugin."""
    sips_path = Path("/usr/bin/sips")
    if sips_path.is_file():
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "source.heic"
            output_path = Path(temp_dir) / "converted.jpg"
            source_path.write_bytes(content)
            subprocess.run(
                [str(sips_path), "-s", "format", "jpeg", str(source_path), "--out", str(output_path)],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                timeout=60,
            )
            return output_path.read_bytes()

    from PIL import Image
    from pillow_heif import register_heif_opener

    register_heif_opener()
    with Image.open(io.BytesIO(content)) as image:
        converted = io.BytesIO()
        image.convert("RGB").save(converted, format="JPEG", quality=92)
        return converted.getvalue()


def convert_heic_blob(metadata_path, blob_path, metadata):
    """Convert HEIC images to JPEG so clients without HEIC decoding can display them."""
    name = str(metadata.get("name", ""))
    mime_type = str(metadata.get("mimeType", "")).lower()
    if metadata.get("convertedFromHeic") or not (
        mime_type in ("image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence")
        or Path(name).suffix.lower() in (".heic", ".heif")
    ):
        return metadata

    try:
        converted = convert_heic_data(blob_path.read_bytes())
        if not converted:
            raise OSError("HEIC 轉換沒有產生 JPEG 檔案")
        blob_path.write_bytes(converted)
        if Path(name).suffix.lower() in (".heic", ".heif"):
            metadata["name"] = str(Path(name).with_suffix(".jpg"))
        metadata["mimeType"] = "image/jpeg"
        metadata["convertedFromHeic"] = True
        metadata["modifiedAt"] = int(datetime.now(timezone.utc).timestamp() * 1000)
        temp_metadata_path = metadata_path.with_suffix(".json.tmp")
        temp_metadata_path.write_text(json.dumps(metadata, ensure_ascii=False), encoding="utf-8")
        temp_metadata_path.replace(metadata_path)
        metadata.pop("conversionError", None)
    except (OSError, subprocess.SubprocessError, ImportError, ValueError) as error:
        metadata["conversionError"] = f"HEIC 轉換失敗：{error}"
    return metadata


class AppHandler(BaseHTTPRequestHandler):
    server_version = "ClassroomPWA/1.0"

    def log_message(self, format_string, *args):
        print("%s - %s" % (self.address_string(), format_string % args))

    def authorized(self):
        supplied = self.headers.get("Authorization", "")
        expected = "Basic " + base64.b64encode(
            f"{USERNAME}:{PASSWORD}".encode("utf-8")
        ).decode("ascii")
        if hmac.compare_digest(supplied, expected):
            return True
        self.send_response(401)
        self.send_header("WWW-Authenticate", 'Basic realm="Classroom PWA", charset="UTF-8"')
        self.send_header("Content-Length", "0")
        self.end_headers()
        return False

    def do_GET(self):
        parsed = urlsplit(self.path)
        if parsed.path == "/healthz":
            send_json(self, 200, {"ok": True})
            return
        if not self.authorized():
            return

        if parsed.path == "/api/state":
            try:
                with STATE_LOCK:
                    state = read_state()
                send_json(self, 200, state)
            except (OSError, ValueError, json.JSONDecodeError) as error:
                send_json(self, 500, {"error": f"無法讀取 Drive 資料：{error}"})
            return

        if parsed.path == "/api/question-images":
            class_key = parse_qs(parsed.query).get("classKey", [""])[0]
            if not CLASS_KEY_RE.fullmatch(class_key):
                send_json(self, 400, {"error": "班別格式錯誤"})
                return
            try:
                images = []
                with QUESTION_IMAGES_LOCK:
                    if QUESTION_IMAGES_DIR.exists():
                        for metadata_path in QUESTION_IMAGES_DIR.glob("*.json"):
                            identifier = metadata_path.stem
                            _, blob_path = image_paths(identifier)
                            metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
                            if (
                                metadata.get("classKey") == class_key
                                and not metadata.get("deleted")
                                and not metadata.get("syncDisabled")
                                and blob_path
                                and blob_path.is_file()
                            ):
                                metadata = convert_heic_blob(metadata_path, blob_path, metadata)
                            if metadata.get("classKey") == class_key and (
                                metadata.get("deleted")
                                or metadata.get("syncDisabled")
                                or (blob_path and blob_path.is_file())
                            ):
                                images.append(metadata)
                images.sort(key=lambda image: (image.get("createdAt", 0), image["id"]))
                send_json(self, 200, {"images": images})
            except (OSError, ValueError, json.JSONDecodeError) as error:
                send_json(self, 500, {"error": f"無法讀取題目圖片：{error}"})
            return

        image_blob_match = re.fullmatch(r"/api/question-images/([A-Za-z0-9._-]{1,80})/blob", parsed.path)
        if image_blob_match:
            metadata_path, blob_path = image_paths(image_blob_match.group(1))
            try:
                with QUESTION_IMAGES_LOCK:
                    if not metadata_path.is_file() or not blob_path.is_file():
                        send_json(self, 404, {"error": "找不到題目圖片"})
                        return
                    metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
                    content = blob_path.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", metadata.get("mimeType") or "application/octet-stream")
                self.send_header("Content-Length", str(len(content)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(content)
            except (OSError, ValueError, json.JSONDecodeError) as error:
                send_json(self, 500, {"error": f"無法讀取題目圖片：{error}"})
            return

        if parsed.path in ("", "/"):
            self.send_response(302)
            self.send_header("Location", "/html/index_20261126.html?tab=wheel")
            self.end_headers()
            return

        relative_path = parsed.path.lstrip("/")
        if not relative_path or any(part.startswith(".") for part in Path(relative_path).parts):
            send_json(self, 404, {"error": "找不到檔案"})
            return
        top_level = Path(relative_path).parts[0]
        if top_level not in ("html", "js", "app.css"):
            send_json(self, 404, {"error": "找不到檔案"})
            return

        file_path = (APP_ROOT / relative_path).resolve()
        try:
            file_path.relative_to(APP_ROOT)
        except ValueError:
            send_json(self, 404, {"error": "找不到檔案"})
            return
        if not file_path.is_file():
            send_json(self, 404, {"error": "找不到檔案"})
            return

        content = file_path.read_bytes()
        content_type, _ = mimetypes.guess_type(str(file_path))
        if file_path.suffix == ".webmanifest":
            content_type = "application/manifest+json"
        if content_type and (content_type.startswith("text/") or content_type in ("application/javascript", "application/manifest+json")):
            content_type += "; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", content_type or "application/octet-stream")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(content)

    def do_POST(self):
        parsed = urlsplit(self.path)
        if not self.authorized():
            return
        if parsed.path == "/api/convert-heic":
            try:
                size = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                send_json(self, 400, {"error": "請求格式錯誤"})
                return
            if size <= 0 or size > MAX_IMAGE_SIZE:
                send_json(self, 413, {"error": "圖片大小無效（上限 30 MB）"})
                return
            content = self.rfile.read(size)
            if len(content) != size:
                send_json(self, 400, {"error": "圖片資料不完整"})
                return
            try:
                converted = convert_heic_data(content)
                self.send_response(200)
                self.send_header("Content-Type", "image/jpeg")
                self.send_header("Content-Length", str(len(converted)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(converted)
            except (OSError, subprocess.SubprocessError, ImportError, ValueError) as error:
                send_json(self, 422, {"error": "伺服器無法轉換此 HEIC 圖片"})
            return
        if parsed.path == "/api/question-images/exclude":
            try:
                size = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                send_json(self, 400, {"error": "請求格式錯誤"})
                return
            if size <= 0 or size > 1024 * 1024:
                send_json(self, 413, {"error": "圖片清單大小無效"})
                return
            try:
                body = json.loads(self.rfile.read(size).decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                send_json(self, 400, {"error": "JSON 格式錯誤"})
                return
            class_key = body.get("classKey", "") if isinstance(body, dict) else ""
            identifiers = body.get("ids", []) if isinstance(body, dict) else []
            if not CLASS_KEY_RE.fullmatch(str(class_key)) or not isinstance(identifiers, list):
                send_json(self, 400, {"error": "班別或圖片清單格式錯誤"})
                return
            if len(identifiers) > 500 or any(
                not isinstance(identifier, str) or not IMAGE_ID_RE.fullmatch(identifier)
                for identifier in identifiers
            ):
                send_json(self, 400, {"error": "圖片 ID 格式錯誤"})
                return
            excluded = []
            try:
                with QUESTION_IMAGES_LOCK:
                    for identifier in dict.fromkeys(identifiers):
                        metadata_path, blob_path = image_paths(identifier)
                        if not metadata_path.is_file():
                            continue
                        metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
                        if metadata.get("classKey") != class_key or metadata.get("deleted"):
                            continue
                        metadata["syncDisabled"] = True
                        metadata["modifiedAt"] = int(datetime.now(timezone.utc).timestamp() * 1000)
                        metadata["strokes"] = []
                        temp_path = metadata_path.with_suffix(".json.tmp")
                        temp_path.write_text(json.dumps(metadata, ensure_ascii=False), encoding="utf-8")
                        temp_path.replace(metadata_path)
                        blob_path.unlink(missing_ok=True)
                        excluded.append(identifier)
                send_json(self, 200, {"ok": True, "excludedIds": excluded})
            except (OSError, ValueError, json.JSONDecodeError) as error:
                send_json(self, 500, {"error": f"無法取消圖片同步：{error}"})
            return

        if parsed.path != "/api/state":
            send_json(self, 404, {"error": "找不到 API"})
            return

        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            send_json(self, 400, {"error": "請求格式錯誤"})
            return
        if size <= 0 or size > MAX_BODY_SIZE:
            send_json(self, 413, {"error": "資料大小無效"})
            return

        try:
            body = json.loads(self.rfile.read(size).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            send_json(self, 400, {"error": "JSON 格式錯誤"})
            return
        if not isinstance(body, dict):
            send_json(self, 400, {"error": "資料格式錯誤"})
            return
        if body.get("appState") is not None and not isinstance(body["appState"], dict):
            send_json(self, 400, {"error": "主 app 資料格式錯誤"})
            return
        if body.get("homeworkData") is not None and not isinstance(body["homeworkData"], dict):
            send_json(self, 400, {"error": "功課資料格式錯誤"})
            return

        try:
            with STATE_LOCK:
                current = read_state()
                if body.get("expectedRevision") != current["revision"]:
                    send_json(self, 409, {
                        "error": "另一部裝置已更新資料，請重新載入後再修改。",
                        "revision": current["revision"],
                    })
                    return

                incoming_app_state = body.get("appState")
                if isinstance(incoming_app_state, dict):
                    preserve_student_names(current.get("appState"), incoming_app_state)
                updated = {
                    "schemaVersion": 1,
                    "initialized": True,
                    "revision": current["revision"] + 1,
                    "updatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                    "appState": incoming_app_state,
                    "homeworkData": body.get("homeworkData"),
                }
                DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
                temp_file = DATA_FILE.with_name(DATA_FILE.name + ".tmp")
                temp_file.write_text(
                    json.dumps(updated, ensure_ascii=False, indent=2) + "\n",
                    encoding="utf-8",
                )
                temp_file.replace(DATA_FILE)
            send_json(self, 200, {
                "ok": True,
                "revision": updated["revision"],
                "updatedAt": updated["updatedAt"],
            })
        except (OSError, ValueError, json.JSONDecodeError) as error:
            send_json(self, 500, {"error": f"無法儲存 Drive 資料：{error}"})

    def do_PUT(self):
        parsed = urlsplit(self.path)
        if not self.authorized():
            return

        metadata_match = re.fullmatch(r"/api/question-images/([A-Za-z0-9._-]{1,80})", parsed.path)
        blob_match = re.fullmatch(r"/api/question-images/([A-Za-z0-9._-]{1,80})/blob", parsed.path)
        if not metadata_match and not blob_match:
            send_json(self, 404, {"error": "找不到 API"})
            return

        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            send_json(self, 400, {"error": "請求格式錯誤"})
            return

        identifier = (metadata_match or blob_match).group(1)
        metadata_path, blob_path = image_paths(identifier)
        if blob_match:
            if size <= 0 or size > MAX_IMAGE_SIZE:
                send_json(self, 413, {"error": "圖片大小無效（上限 30 MB）"})
                return
            content = self.rfile.read(size)
            if len(content) != size:
                send_json(self, 400, {"error": "圖片資料不完整"})
                return
            try:
                with QUESTION_IMAGES_LOCK:
                    if not metadata_path.is_file():
                        send_json(self, 404, {"error": "請先儲存圖片資料"})
                        return
                    existing_metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
                    if existing_metadata.get("syncDisabled"):
                        send_json(self, 409, {"error": "此圖片已設定為不同步"})
                        return
                    QUESTION_IMAGES_DIR.mkdir(parents=True, exist_ok=True)
                    temp_path = blob_path.with_suffix(".blob.tmp")
                    temp_path.write_bytes(content)
                    temp_path.replace(blob_path)
                    convert_heic_blob(metadata_path, blob_path, existing_metadata)
                send_json(self, 200, {"ok": True})
            except OSError as error:
                send_json(self, 500, {"error": f"無法儲存圖片檔：{error}"})
            return

        if size <= 0 or size > MAX_BODY_SIZE:
            send_json(self, 413, {"error": "圖片資料大小無效"})
            return
        try:
            body = json.loads(self.rfile.read(size).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            send_json(self, 400, {"error": "JSON 格式錯誤"})
            return
        if not isinstance(body, dict):
            send_json(self, 400, {"error": "圖片資料格式錯誤"})
            return
        class_key = body.get("classKey", "")
        strokes = body.get("strokes", [])
        if not CLASS_KEY_RE.fullmatch(str(class_key)):
            send_json(self, 400, {"error": "班別格式錯誤"})
            return
        if not isinstance(strokes, list):
            send_json(self, 400, {"error": "筆跡資料格式錯誤"})
            return
        metadata = {
            "id": identifier,
            "classKey": class_key,
            "name": str(body.get("name", "題目圖片"))[:250],
            "mimeType": str(body.get("mimeType", "application/octet-stream"))[:100],
            "createdAt": int(body.get("createdAt", 0) or 0),
            "modifiedAt": int(body.get("modifiedAt", 0) or 0),
            "strokes": strokes,
        }
        try:
            with QUESTION_IMAGES_LOCK:
                QUESTION_IMAGES_DIR.mkdir(parents=True, exist_ok=True)
                if metadata_path.is_file():
                    existing_metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
                    if existing_metadata.get("syncDisabled"):
                        send_json(self, 409, {"error": "此圖片已設定為不同步"})
                        return
                temp_path = metadata_path.with_suffix(".json.tmp")
                temp_path.write_text(json.dumps(metadata, ensure_ascii=False), encoding="utf-8")
                temp_path.replace(metadata_path)
            send_json(self, 200, {"ok": True})
        except (OSError, ValueError) as error:
            send_json(self, 500, {"error": f"無法儲存圖片資料：{error}"})

    def do_DELETE(self):
        parsed = urlsplit(self.path)
        if not self.authorized():
            return
        match = re.fullmatch(r"/api/question-images/([A-Za-z0-9._-]{1,80})", parsed.path)
        if not match:
            send_json(self, 404, {"error": "找不到 API"})
            return
        metadata_path, blob_path = image_paths(match.group(1))
        try:
            with QUESTION_IMAGES_LOCK:
                if metadata_path.is_file():
                    metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
                    metadata["deleted"] = True
                    metadata["modifiedAt"] = int(datetime.now(timezone.utc).timestamp() * 1000)
                    temp_path = metadata_path.with_suffix(".json.tmp")
                    temp_path.write_text(json.dumps(metadata, ensure_ascii=False), encoding="utf-8")
                    temp_path.replace(metadata_path)
                blob_path.unlink(missing_ok=True)
            send_json(self, 200, {"ok": True})
        except (OSError, ValueError, json.JSONDecodeError) as error:
            send_json(self, 500, {"error": f"無法移除題目圖片：{error}"})


if __name__ == "__main__":
    DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
    print(f"Serving PWA from: {APP_ROOT}")
    print(f"JSON data file: {DATA_FILE}")
    print(f"Login username: {USERNAME}")
    if os.environ.get("APP_PASSWORD"):
        print("Login password: configured in APP_PASSWORD (not shown)")
    else:
        print(f"Login password: {PASSWORD}")
    print(f"Open app: /html/index_20261126.html (port {PORT})")
    if os.environ.get("RENDER"):
        print("Cloud deployment: use the HTTPS service URL; persistent data is stored under DATA_FILE.")
    else:
        print("Use only on a trusted private Wi-Fi network; HTTP Basic Auth is not encrypted.")
    ThreadingHTTPServer(("0.0.0.0", PORT), AppHandler).serve_forever()
