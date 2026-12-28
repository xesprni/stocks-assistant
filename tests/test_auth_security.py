import json
import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

import app.config as config_module
import app.core.app_store as app_store_module
from app.core.app_store import APP_DB_ENV, reset_app_store_for_tests
from app.core.security import (
    create_access_token,
    hash_password,
    hash_refresh_token,
    verify_password,
)
from app.core.serialization import to_payload
from app.core.tracing import TraceStore
from app.deps import get_session_store, get_trace_store
from app.main import app


class AuthSecurityTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old_db_path = os.environ.get(APP_DB_ENV)
        self.db_path = Path(self.tmp.name) / "app.db"
        self.workspace = Path(self.tmp.name) / "workspace"
        os.environ[APP_DB_ENV] = str(self.db_path)
        self.store = reset_app_store_for_tests(self.db_path)
        self.store.set_config_values({"workspace_dir": str(self.workspace)})
        config_module._config_instance = None
        get_session_store.cache_clear()
        get_trace_store.cache_clear()
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close()
        config_module._config_instance = None
        get_session_store.cache_clear()
        get_trace_store.cache_clear()
        app_store_module._app_store = None
        if self.old_db_path is None:
            os.environ.pop(APP_DB_ENV, None)
        else:
            os.environ[APP_DB_ENV] = self.old_db_path
        self.tmp.cleanup()

    def setup_admin(self):
        response = self.client.post(
            "/api/v1/auth/setup",
            json={"username": "admin", "password": "Password123!", "display_name": "Admin"},
        )
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def login_device(self, username, device_id):
        response = self.client.post(
            "/api/v1/auth/login",
            json={"username": username, "password": "Password123!", "device_id": device_id},
        )
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_password_hash_round_trip(self):
        password_hash = hash_password("Password123!")
        self.assertTrue(verify_password("Password123!", password_hash))
        self.assertFalse(verify_password("wrong-password", password_hash))

    def test_setup_only_once_and_protected_api_requires_token(self):
        unauthorized = self.client.get("/api/v1/config")
        self.assertEqual(unauthorized.status_code, 503)
        self.assertTrue(unauthorized.json()["setup_required"])

        tokens = self.setup_admin()
        duplicate = self.client.post(
            "/api/v1/auth/setup",
            json={"username": "another", "password": "Password123!", "display_name": "Another"},
        )
        self.assertEqual(duplicate.status_code, 409)

        protected = self.client.get("/api/v1/config")
        self.assertEqual(protected.status_code, 401)

        authenticated = self.client.get(
            "/api/v1/auth/me",
            headers={"Authorization": f"Bearer {tokens['access_token']}"},
        )
        self.assertEqual(authenticated.status_code, 200)
        self.assertEqual(authenticated.json()["username"], "admin")

    def test_dev_login_is_disabled_by_default(self):
        response = self.client.post("/api/v1/auth/dev-login")

        self.assertEqual(response.status_code, 404)

    def test_dev_login_creates_local_admin_when_enabled(self):
        with patch.dict(os.environ, {"STOCKS_ASSISTANT_DEV_AUTH": "1"}):
            response = self.client.post(
                "/api/v1/auth/dev-login", headers={"X-Device-Id": "dev-browser"}
            )

        self.assertEqual(response.status_code, 200, response.text)
        tokens = response.json()
        self.assertEqual(tokens["user"]["username"], "dev_admin")
        self.assertIn("admin", tokens["user"]["roles"])
        self.assertIn("*", tokens["user"]["permissions"])

        protected = self.client.get(
            "/api/v1/config",
            headers={
                "Authorization": f"Bearer {tokens['access_token']}",
                "X-Device-Id": "dev-browser",
            },
        )
        self.assertEqual(protected.status_code, 200, protected.text)

    def test_refresh_token_rotation_revokes_previous_token(self):
        tokens = self.setup_admin()

        rotated = self.client.post(
            "/api/v1/auth/refresh", json={"refresh_token": tokens["refresh_token"]}
        )
        self.assertEqual(rotated.status_code, 200, rotated.text)
        next_refresh = rotated.json()["refresh_token"]

        old_record = self.store.get_refresh_token(hash_refresh_token(tokens["refresh_token"]))
        assert old_record is not None
        self.assertIsNotNone(old_record["revoked_at"])

        replay = self.client.post(
            "/api/v1/auth/refresh", json={"refresh_token": tokens["refresh_token"]}
        )
        self.assertEqual(replay.status_code, 401)

        logout = self.client.post("/api/v1/auth/logout", json={"refresh_token": next_refresh})
        self.assertEqual(logout.status_code, 200)
        after_logout = self.client.post(
            "/api/v1/auth/refresh", json={"refresh_token": next_refresh}
        )
        self.assertEqual(after_logout.status_code, 401)

    def test_profile_update_stores_avatar_data_url(self):
        tokens = self.setup_admin()
        headers = {"Authorization": f"Bearer {tokens['access_token']}"}
        avatar = "data:image/png;base64,iVBORw0KGgo="

        response = self.client.patch(
            "/api/v1/auth/me/profile",
            headers=headers,
            json={"display_name": "Admin User", "avatar_base64": avatar},
        )

        self.assertEqual(response.status_code, 200, response.text)
        payload = response.json()
        self.assertEqual(payload["display_name"], "Admin User")
        self.assertEqual(payload["avatar_base64"], avatar)

        me = self.client.get("/api/v1/auth/me", headers=headers)
        self.assertEqual(me.status_code, 200, me.text)
        self.assertEqual(me.json()["avatar_base64"], avatar)

    def test_profile_update_rejects_non_image_avatar(self):
        tokens = self.setup_admin()
        response = self.client.patch(
            "/api/v1/auth/me/profile",
            headers={"Authorization": f"Bearer {tokens['access_token']}"},
            json={"avatar_base64": "data:text/plain;base64,SGVsbG8="},
        )

        self.assertEqual(response.status_code, 400)

    def test_login_sessions_are_listed_and_can_be_revoked(self):
        tokens = self.setup_admin()
        headers = {"Authorization": f"Bearer {tokens['access_token']}"}

        listed = self.client.get("/api/v1/auth/sessions", headers=headers)
        self.assertEqual(listed.status_code, 200, listed.text)
        body = listed.json()
        self.assertEqual(body["max_lifetime_days"], 30)
        self.assertEqual(body["max_devices_per_user"], 5)
        self.assertEqual(body["refresh_token_days"], 7)
        self.assertEqual(len(body["sessions"]), 1)
        session = body["sessions"][0]
        self.assertTrue(session["is_current"])
        self.assertTrue(session["is_active"])

        revoked = self.client.delete(f"/api/v1/auth/sessions/{session['id']}", headers=headers)
        self.assertEqual(revoked.status_code, 200, revoked.text)
        self.assertTrue(revoked.json()["revoked_current"])

        blocked = self.client.get("/api/v1/auth/me", headers=headers)
        self.assertEqual(blocked.status_code, 401)
        refresh = self.client.post(
            "/api/v1/auth/refresh", json={"refresh_token": tokens["refresh_token"]}
        )
        self.assertEqual(refresh.status_code, 401)

    def test_same_device_relogin_is_listed_as_one_device(self):
        response = self.client.post(
            "/api/v1/auth/setup",
            json={
                "username": "admin",
                "password": "Password123!",
                "display_name": "Admin",
                "device_id": "browser-1",
            },
        )
        self.assertEqual(response.status_code, 200, response.text)
        first_tokens = response.json()

        logout = self.client.post(
            "/api/v1/auth/logout", json={"refresh_token": first_tokens["refresh_token"]}
        )
        self.assertEqual(logout.status_code, 200, logout.text)

        second = self.client.post(
            "/api/v1/auth/login",
            json={"username": "admin", "password": "Password123!", "device_id": "browser-1"},
        )
        self.assertEqual(second.status_code, 200, second.text)
        headers = {"Authorization": f"Bearer {second.json()['access_token']}"}

        listed = self.client.get("/api/v1/auth/sessions", headers=headers)
        self.assertEqual(listed.status_code, 200, listed.text)
        sessions = listed.json()["sessions"]
        self.assertEqual(len(sessions), 1)
        self.assertEqual(sessions[0]["id"], "browser-1")
        self.assertEqual(sessions[0]["device_id"], "browser-1")
        self.assertEqual(sessions[0]["session_count"], 2)
        self.assertEqual(len(sessions[0]["records"]), 2)
        self.assertTrue(sessions[0]["is_active"])
        self.assertTrue(sessions[0]["is_current"])

        old_record = next(record for record in sessions[0]["records"] if not record["is_current"])
        deleted = self.client.delete(
            f"/api/v1/auth/sessions/browser-1/records/{old_record['id']}", headers=headers
        )
        self.assertEqual(deleted.status_code, 200, deleted.text)
        self.assertFalse(deleted.json()["deleted_current"])

        relisted = self.client.get("/api/v1/auth/sessions", headers=headers)
        self.assertEqual(relisted.status_code, 200, relisted.text)
        self.assertEqual(relisted.json()["sessions"][0]["session_count"], 1)

    def test_revoke_others_is_scoped_to_normal_user_and_invalidates_tokens(self):
        admin = self.setup_admin()
        self.store.create_user(
            username="trader", password_hash=hash_password("Password123!"), role_names=["user"]
        )
        current = self.login_device("trader", "shared-browser")
        other = self.login_device("trader", "other-browser")
        admin_other = self.login_device("admin", "other-browser")

        response = self.client.post(
            f"/api/v1/auth/sessions/revoke-others?user_id={admin['user']['id']}",
            json={"user_id": admin["user"]["id"], "device_id": "other-browser"},
            headers={
                "Authorization": f"Bearer {current['access_token']}",
                "X-Device-Id": "other-browser",
            },
        )

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(
            response.json(), {"status": "ok", "revoked_devices": 1, "revoked_sessions": 1}
        )
        for tokens in (admin, admin_other, current):
            checked = self.client.get(
                "/api/v1/auth/me", headers={"Authorization": f"Bearer {tokens['access_token']}"}
            )
            self.assertEqual(checked.status_code, 200, checked.text)
        other_access = self.client.get(
            "/api/v1/auth/me", headers={"Authorization": f"Bearer {other['access_token']}"}
        )
        self.assertEqual(other_access.status_code, 401)
        other_refresh = self.client.post(
            "/api/v1/auth/refresh", json={"refresh_token": other["refresh_token"]}
        )
        self.assertEqual(other_refresh.status_code, 401)

    def test_admin_revoke_others_does_not_affect_other_users(self):
        admin = self.setup_admin()
        self.login_device("admin", "other-browser")
        user = self.store.create_user(
            username="trader", password_hash=hash_password("Password123!"), role_names=["user"]
        )
        trader = self.login_device("trader", "other-browser")

        response = self.client.post(
            f"/api/v1/auth/sessions/revoke-others?user_id={user['id']}",
            headers={"Authorization": f"Bearer {admin['access_token']}"},
        )

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(
            response.json(), {"status": "ok", "revoked_devices": 1, "revoked_sessions": 1}
        )
        checked = self.client.get(
            "/api/v1/auth/me", headers={"Authorization": f"Bearer {trader['access_token']}"}
        )
        self.assertEqual(checked.status_code, 200, checked.text)

    def test_revoke_others_preserves_all_current_device_records_and_is_idempotent(self):
        current = self.setup_admin()
        current_record = self.store.get_refresh_token(hash_refresh_token(current["refresh_token"]))
        assert current_record is not None
        current_session = self.store.get_login_session(current_record["session_id"])
        assert current_session is not None
        current_device = current_session["device_id"]
        current_second = self.login_device("admin", current_device)
        other = self.login_device("admin", "other-browser")
        other_second = self.login_device("admin", "other-browser")
        # 模拟迁移或并发登录遗留的同设备多个活跃会话，批量退出必须按设备保留整组。
        with self.store.connect() as conn:
            conn.execute("UPDATE login_sessions SET revoked_at = NULL")
            conn.execute("UPDATE refresh_tokens SET revoked_at = NULL")
            conn.commit()

        headers = {"Authorization": f"Bearer {current['access_token']}"}
        first = self.client.post("/api/v1/auth/sessions/revoke-others", headers=headers)
        second = self.client.post("/api/v1/auth/sessions/revoke-others", headers=headers)

        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(
            first.json(), {"status": "ok", "revoked_devices": 1, "revoked_sessions": 2}
        )
        self.assertEqual(second.status_code, 200, second.text)
        self.assertEqual(
            second.json(), {"status": "ok", "revoked_devices": 0, "revoked_sessions": 0}
        )
        for tokens in (current, current_second):
            checked = self.client.get(
                "/api/v1/auth/me", headers={"Authorization": f"Bearer {tokens['access_token']}"}
            )
            self.assertEqual(checked.status_code, 200, checked.text)
            refreshed = self.client.post(
                "/api/v1/auth/refresh", json={"refresh_token": tokens["refresh_token"]}
            )
            self.assertEqual(refreshed.status_code, 200, refreshed.text)
        for tokens in (other, other_second):
            record = self.store.get_refresh_token(hash_refresh_token(tokens["refresh_token"]))
            assert record is not None
            self.assertIsNotNone(record["revoked_at"])
        with self.store.connect() as conn:
            audits = conn.execute(
                "SELECT * FROM audit_events WHERE action = 'auth.sessions_revoke_others'"
            ).fetchall()
        self.assertEqual(len(audits), 2)
        details = [json.loads(item["detail_json"]) for item in audits]
        self.assertEqual({item["user_id"] for item in audits}, {current["user"]["id"]})
        self.assertEqual({item["revoked_sessions"] for item in details}, {0, 2})
        changed = next(item for item in details if item["revoked_sessions"])
        self.assertEqual(changed["current_device_id"], current_device)
        self.assertEqual(changed["revoked_device_ids"], ["other-browser"])
        self.assertEqual(len(changed["revoked_session_ids"]), 2)

    def test_revoke_others_skips_expired_and_revoked_records_but_revokes_offline_sessions(self):
        current = self.setup_admin()
        offline = self.login_device("admin", "offline-browser")
        expired = self.login_device("admin", "expired-browser")
        revoked = self.login_device("admin", "revoked-browser")
        old_time = (datetime.now(UTC) - timedelta(hours=1)).replace(microsecond=0).isoformat()
        self.client.post("/api/v1/auth/logout", json={"refresh_token": revoked["refresh_token"]})
        with self.store.connect() as conn:
            conn.execute(
                "UPDATE login_sessions SET expires_at = ? WHERE device_id = 'expired-browser'",
                (old_time,),
            )
            conn.execute(
                "UPDATE login_sessions SET last_seen_at = ? WHERE device_id = 'offline-browser'",
                (old_time,),
            )
            conn.execute(
                "UPDATE refresh_tokens SET expires_at = ? WHERE token_hash = ?",
                (old_time, hash_refresh_token(offline["refresh_token"])),
            )
            conn.commit()

        response = self.client.post(
            "/api/v1/auth/sessions/revoke-others",
            headers={"Authorization": f"Bearer {current['access_token']}"},
        )

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(
            response.json(), {"status": "ok", "revoked_devices": 1, "revoked_sessions": 1}
        )
        offline_access = self.client.get(
            "/api/v1/auth/me", headers={"Authorization": f"Bearer {offline['access_token']}"}
        )
        self.assertEqual(offline_access.status_code, 401)
        expired_record = self.store.get_refresh_token(hash_refresh_token(expired["refresh_token"]))
        assert expired_record is not None
        expired_session = self.store.get_login_session(expired_record["session_id"])
        assert expired_session is not None
        self.assertIsNone(expired_session["revoked_at"])

    def test_concurrent_revoke_others_counts_each_session_once(self):
        current = self.setup_admin()
        self.login_device("admin", "other-browser")
        record = self.store.get_refresh_token(hash_refresh_token(current["refresh_token"]))
        assert record is not None
        with ThreadPoolExecutor(max_workers=2) as executor:
            requests = [
                executor.submit(
                    self.store.revoke_other_login_devices,
                    current["user"]["id"],
                    current_session_id=record["session_id"],
                )
                for _ in range(2)
            ]
            results = [request.result(timeout=10) for request in requests]
        self.assertEqual(sorted(item["revoked_sessions"] for item in results), [0, 1])
        self.assertEqual(sorted(item["revoked_devices"] for item in results), [0, 1])

    def test_revoke_others_rejects_unverifiable_current_device(self):
        current = self.setup_admin()
        self.login_device("admin", "other-browser")
        user = self.store.get_user_by_id(current["user"]["id"])
        assert user is not None
        legacy_token = create_access_token(user)
        response = self.client.post(
            "/api/v1/auth/sessions/revoke-others",
            headers={"Authorization": f"Bearer {legacy_token}", "X-Device-Id": "other-browser"},
        )
        self.assertEqual(response.status_code, 409, response.text)
        self.assertIn("sign in again", response.json()["detail"])

        current_record = self.store.get_refresh_token(hash_refresh_token(current["refresh_token"]))
        assert current_record is not None
        with self.store.connect() as conn:
            conn.execute(
                "UPDATE login_sessions SET device_id = '' WHERE id = ?",
                (current_record["session_id"],),
            )
            conn.commit()
        missing_device = self.client.post(
            "/api/v1/auth/sessions/revoke-others",
            headers={"Authorization": f"Bearer {current['access_token']}"},
        )
        self.assertEqual(missing_device.status_code, 409, missing_device.text)
        self.assertTrue(
            all(not item["revoked_at"] for item in self.store.list_login_sessions(user["id"]))
        )

    def test_revoke_others_rejects_invalid_expired_and_revoked_tokens(self):
        current = self.setup_admin()
        other = self.login_device("admin", "other-browser")
        record = self.store.get_refresh_token(hash_refresh_token(current["refresh_token"]))
        assert record is not None
        user = self.store.get_user_by_id(current["user"]["id"])
        assert user is not None
        with patch("app.core.security.ACCESS_TOKEN_MINUTES", -1):
            expired_token = create_access_token(user, session_id=record["session_id"])
        for token in ("invalid-token", expired_token):
            response = self.client.post(
                "/api/v1/auth/sessions/revoke-others",
                headers={"Authorization": f"Bearer {token}"},
            )
            self.assertEqual(response.status_code, 401, response.text)
        expired_at = (datetime.now(UTC) - timedelta(seconds=1)).replace(microsecond=0).isoformat()
        with self.store.connect() as conn:
            conn.execute(
                "UPDATE login_sessions SET expires_at = ? WHERE id = ?",
                (expired_at, record["session_id"]),
            )
            conn.commit()
        expired_session = self.client.post(
            "/api/v1/auth/sessions/revoke-others",
            headers={"Authorization": f"Bearer {current['access_token']}"},
        )
        self.assertEqual(expired_session.status_code, 401, expired_session.text)
        self.store.revoke_login_session(record["session_id"])
        revoked = self.client.post(
            "/api/v1/auth/sessions/revoke-others",
            headers={"Authorization": f"Bearer {current['access_token']}"},
        )
        self.assertEqual(revoked.status_code, 401, revoked.text)
        checked = self.client.get(
            "/api/v1/auth/me", headers={"Authorization": f"Bearer {other['access_token']}"}
        )
        self.assertEqual(checked.status_code, 200, checked.text)

    def test_admin_lists_all_user_login_devices(self):
        admin_tokens = self.setup_admin()
        admin_headers = {"Authorization": f"Bearer {admin_tokens['access_token']}"}
        created = self.client.post(
            "/api/v1/users",
            json={
                "username": "trader",
                "password": "Password123!",
                "display_name": "Trader",
                "roles": ["user"],
            },
            headers=admin_headers,
        )
        self.assertEqual(created.status_code, 200, created.text)
        trader_user_id = created.json()["id"]

        user_login = self.client.post(
            "/api/v1/auth/login",
            json={"username": "trader", "password": "Password123!", "device_id": "trader-laptop"},
        )
        self.assertEqual(user_login.status_code, 200, user_login.text)
        user_headers = {"Authorization": f"Bearer {user_login.json()['access_token']}"}

        admin_list = self.client.get("/api/v1/auth/sessions", headers=admin_headers)
        self.assertEqual(admin_list.status_code, 200, admin_list.text)
        admin_sessions = admin_list.json()["sessions"]
        self.assertIn("admin", {session["username"] for session in admin_sessions})
        self.assertIn("trader", {session["username"] for session in admin_sessions})

        user_list = self.client.get("/api/v1/auth/sessions", headers=user_headers)
        self.assertEqual(user_list.status_code, 200, user_list.text)
        self.assertEqual(
            {session["username"] for session in user_list.json()["sessions"]}, {"trader"}
        )

        deleted = self.client.delete(
            f"/api/v1/auth/sessions/trader-laptop/device?user_id={trader_user_id}",
            headers=admin_headers,
        )
        self.assertEqual(deleted.status_code, 200, deleted.text)
        self.assertEqual(deleted.json()["deleted"], 1)

        blocked = self.client.get("/api/v1/auth/me", headers=user_headers)
        self.assertEqual(blocked.status_code, 401)

        admin_list_after_delete = self.client.get("/api/v1/auth/sessions", headers=admin_headers)
        self.assertEqual(admin_list_after_delete.status_code, 200, admin_list_after_delete.text)
        self.assertNotIn(
            "trader",
            {session["username"] for session in admin_list_after_delete.json()["sessions"]},
        )

    def test_device_heartbeat_updates_online_status(self):
        tokens = self.client.post(
            "/api/v1/auth/setup",
            json={
                "username": "admin",
                "password": "Password123!",
                "display_name": "Admin",
                "device_id": "browser-1",
            },
        ).json()
        headers = {"Authorization": f"Bearer {tokens['access_token']}", "X-Device-Id": "browser-1"}
        old_seen = (datetime.now(UTC) - timedelta(minutes=10)).replace(microsecond=0).isoformat()
        with self.store.connect() as conn:
            conn.execute(
                "UPDATE login_sessions SET last_seen_at = ? WHERE device_id = ?",
                (old_seen, "browser-1"),
            )
            conn.commit()

        before = self.client.get("/api/v1/auth/sessions", headers=headers)
        self.assertEqual(before.status_code, 200, before.text)
        self.assertFalse(before.json()["sessions"][0]["is_online"])

        heartbeat = self.client.post("/api/v1/auth/device/heartbeat", headers=headers)
        self.assertEqual(heartbeat.status_code, 200, heartbeat.text)
        self.assertEqual(heartbeat.json()["device_id"], "browser-1")
        self.assertTrue(heartbeat.json()["is_online"])

        after = self.client.get("/api/v1/auth/sessions", headers=headers)
        self.assertEqual(after.status_code, 200, after.text)
        session = after.json()["sessions"][0]
        self.assertEqual(session["device_id"], "browser-1")
        self.assertTrue(session["is_online"])
        self.assertTrue(session["is_active"])

    def test_heartbeat_tracks_legacy_token_without_session_id(self):
        user = self.store.create_user(
            username="legacy",
            password_hash=hash_password("Password123!"),
            display_name="Legacy",
            role_names=["user"],
        )
        token = create_access_token(user)
        headers = {
            "Authorization": f"Bearer {token}",
            "X-Device-Id": "legacy-browser",
            "user-agent": "Legacy Browser",
        }

        heartbeat = self.client.post("/api/v1/auth/device/heartbeat", headers=headers)
        self.assertEqual(heartbeat.status_code, 200, heartbeat.text)
        self.assertEqual(heartbeat.json()["device_id"], "legacy-browser")

        listed = self.client.get("/api/v1/auth/sessions", headers=headers)
        self.assertEqual(listed.status_code, 200, listed.text)
        sessions = listed.json()["sessions"]
        self.assertEqual(len(sessions), 1)
        self.assertEqual(sessions[0]["device_id"], "legacy-browser")
        self.assertTrue(sessions[0]["is_online"])
        self.assertTrue(sessions[0]["is_active"])

        revoked = self.client.delete("/api/v1/auth/sessions/legacy-browser", headers=headers)
        self.assertEqual(revoked.status_code, 200, revoked.text)
        blocked = self.client.get("/api/v1/auth/me", headers=headers)
        self.assertEqual(blocked.status_code, 401)

    def test_refresh_requires_relogin_after_absolute_session_expiry(self):
        tokens = self.setup_admin()
        record = self.store.get_refresh_token(hash_refresh_token(tokens["refresh_token"]))
        assert record is not None
        expired_at = (datetime.now(UTC) - timedelta(seconds=1)).replace(microsecond=0).isoformat()
        with self.store.connect() as conn:
            conn.execute(
                "UPDATE login_sessions SET expires_at = ? WHERE id = ?",
                (expired_at, record["session_id"]),
            )
            conn.commit()

        refreshed = self.client.post(
            "/api/v1/auth/refresh", json={"refresh_token": tokens["refresh_token"]}
        )
        self.assertEqual(refreshed.status_code, 401)
        self.assertIn("expired", refreshed.json()["detail"].lower())

    def test_login_device_limit_revokes_oldest_active_session(self):
        self.store.set_config_values({"auth_max_devices_per_user": 1})
        config_module._config_instance = None
        tokens = self.setup_admin()
        first_headers = {"Authorization": f"Bearer {tokens['access_token']}"}

        second = self.client.post(
            "/api/v1/auth/login",
            json={"username": "admin", "password": "Password123!"},
            headers={"user-agent": "Second Device"},
        )
        self.assertEqual(second.status_code, 200, second.text)
        second_headers = {"Authorization": f"Bearer {second.json()['access_token']}"}

        old_access = self.client.get("/api/v1/auth/me", headers=first_headers)
        self.assertEqual(old_access.status_code, 401)
        old_refresh = self.client.post(
            "/api/v1/auth/refresh", json={"refresh_token": tokens["refresh_token"]}
        )
        self.assertEqual(old_refresh.status_code, 401)

        listed = self.client.get("/api/v1/auth/sessions", headers=second_headers)
        self.assertEqual(listed.status_code, 200, listed.text)
        sessions = listed.json()["sessions"]
        self.assertEqual(sum(1 for session in sessions if session["is_active"]), 1)
        self.assertEqual(sum(1 for session in sessions if session["is_current"]), 1)

    def test_only_admin_can_update_login_device_limit(self):
        admin_tokens = self.setup_admin()
        admin_headers = {"Authorization": f"Bearer {admin_tokens['access_token']}"}
        updated = self.client.patch(
            "/api/v1/config",
            json={"auth_max_devices_per_user": 2},
            headers=admin_headers,
        )
        self.assertEqual(updated.status_code, 200, updated.text)
        self.assertEqual(updated.json()["auth_max_devices_per_user"], 2)

        created = self.client.post(
            "/api/v1/users",
            json={
                "username": "limited",
                "password": "Password123!",
                "display_name": "Limited",
                "roles": ["user"],
            },
            headers=admin_headers,
        )
        self.assertEqual(created.status_code, 200, created.text)
        login = self.client.post(
            "/api/v1/auth/login", json={"username": "limited", "password": "Password123!"}
        )
        self.assertEqual(login.status_code, 200, login.text)
        user_headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

        denied = self.client.patch(
            "/api/v1/config",
            json={"auth_max_devices_per_user": 3},
            headers=user_headers,
        )
        self.assertEqual(denied.status_code, 403)

    def test_rbac_denies_readonly_user_management(self):
        admin_tokens = self.setup_admin()
        admin_headers = {"Authorization": f"Bearer {admin_tokens['access_token']}"}

        created = self.client.post(
            "/api/v1/users",
            json={
                "username": "viewer",
                "password": "Password123!",
                "display_name": "Viewer",
                "roles": ["readonly"],
            },
            headers=admin_headers,
        )
        self.assertEqual(created.status_code, 200, created.text)

        login = self.client.post(
            "/api/v1/auth/login", json={"username": "viewer", "password": "Password123!"}
        )
        self.assertEqual(login.status_code, 200, login.text)
        viewer_headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

        denied = self.client.get("/api/v1/users", headers=viewer_headers)
        self.assertEqual(denied.status_code, 403)

        readonly_config = self.client.get("/api/v1/config", headers=viewer_headers)
        self.assertEqual(readonly_config.status_code, 200)

    def test_user_manager_can_list_role_names_without_role_management(self):
        self.setup_admin()
        self.store.upsert_role("account-manager", "", ["users:manage"])
        self.store.upsert_role("unassigned", "", ["config:read"])
        self.store.create_user(
            "manager", hash_password("Password123!"), role_names=["account-manager"]
        )
        login = self.client.post(
            "/api/v1/auth/login", json={"username": "manager", "password": "Password123!"}
        )
        headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
        directory = self.client.get("/api/v1/users", headers=headers)
        self.assertEqual(directory.status_code, 200, directory.text)
        self.assertIn("unassigned", directory.json()["role_names"])
        self.assertEqual(self.client.get("/api/v1/roles", headers=headers).status_code, 403)
        duplicate = self.client.post(
            "/api/v1/users",
            json={
                "username": "manager",
                "password": "Another123!",
                "roles": ["account-manager"],
            },
            headers=headers,
        )
        self.assertEqual(duplicate.status_code, 409)
        self.assertEqual(duplicate.json()["detail"], "Username already exists")

    def test_builtin_roles_can_be_modified_and_page_permissions_are_configurable(self):
        admin_tokens = self.setup_admin()
        admin_headers = {"Authorization": f"Bearer {admin_tokens['access_token']}"}

        roles = self.client.get("/api/v1/roles", headers=admin_headers)
        self.assertEqual(roles.status_code, 200, roles.text)
        original = next(role for role in roles.json()["roles"] if role["name"] == "readonly")
        conflict = self.client.put(
            "/api/v1/roles/readonly?create_only=true",
            json={"name": "readonly", "description": "Duplicate", "permissions": ["*"]},
            headers=admin_headers,
        )
        self.assertEqual(conflict.status_code, 409, conflict.text)
        after = self.client.get("/api/v1/roles", headers=admin_headers).json()["roles"]
        self.assertEqual(next(role for role in after if role["name"] == "readonly"), original)
        self.assertEqual(roles.json()["page_permissions"]["news"], "market:read")
        self.assertNotIn("chat", roles.json()["page_permissions"])
        self.assertNotIn("market", roles.json()["page_permissions"])
        self.assertNotIn("market_config", roles.json()["page_permissions"])

        removed_page = self.client.put(
            "/api/v1/roles/pages/market",
            json={"permission": "market:read"},
            headers=admin_headers,
        )
        self.assertEqual(removed_page.status_code, 400)

        updated_page = self.client.put(
            "/api/v1/roles/pages/news",
            json={"permission": "config:read"},
            headers=admin_headers,
        )
        self.assertEqual(updated_page.status_code, 200, updated_page.text)
        self.assertEqual(updated_page.json()["page_permissions"]["news"], "config:read")

        updated_role = self.client.put(
            "/api/v1/roles/readonly",
            json={
                "name": "readonly",
                "description": "Narrow read-only role",
                "permissions": ["config:read"],
            },
            headers=admin_headers,
        )
        self.assertEqual(updated_role.status_code, 200, updated_role.text)
        self.assertTrue(updated_role.json()["builtin"])
        self.assertEqual(updated_role.json()["permissions"], ["config:read"])

        # Re-initializing the store must not reset edited built-in role grants.
        self.store = reset_app_store_for_tests(self.db_path)
        readonly = next(role for role in self.store.list_roles() if role["name"] == "readonly")
        self.assertTrue(readonly["builtin"])
        self.assertEqual(readonly["permissions"], ["config:read"])
        self.assertEqual(self.store.list_page_permissions()["news"], "config:read")

    def test_clear_all_chat_sessions_deletes_attached_tracing(self):
        tokens = self.setup_admin()
        headers = {"Authorization": f"Bearer {tokens['access_token']}"}

        first = self.client.post("/api/v1/agent/sessions", json={"title": "First"}, headers=headers)
        self.assertEqual(first.status_code, 200, first.text)
        second = self.client.post(
            "/api/v1/agent/sessions", json={"title": "Second"}, headers=headers
        )
        self.assertEqual(second.status_code, 200, second.text)

        session_id = first.json()["id"]
        trace_store = TraceStore(str(self.workspace))
        run = to_payload(trace_store.create_run(session_id=session_id, user_message="trace me"))
        trace_store.add_event(
            run_id=run["run_id"], node_type="llm", title="LLM", parent_id=run["root_event_id"]
        )
        self.assertEqual(
            len(to_payload(trace_store.get_session_traces(session_id=session_id))["runs"]), 1
        )

        cleared = self.client.delete("/api/v1/agent/sessions", headers=headers)
        self.assertEqual(cleared.status_code, 200, cleared.text)
        self.assertEqual(cleared.json()["deleted"], 2)
        self.assertEqual(cleared.json()["tracing"], "cleared_by_session_cascade")

        listed = self.client.get("/api/v1/agent/sessions", headers=headers)
        self.assertEqual(listed.status_code, 200, listed.text)
        self.assertEqual(listed.json()["total"], 0)
        self.assertEqual(
            to_payload(trace_store.get_session_traces(session_id=session_id))["runs"], []
        )

    def test_user_can_change_own_password(self):
        admin_tokens = self.setup_admin()
        admin_headers = {"Authorization": f"Bearer {admin_tokens['access_token']}"}

        created = self.client.post(
            "/api/v1/users",
            json={
                "username": "trader",
                "password": "Password123!",
                "display_name": "Trader",
                "roles": ["user"],
            },
            headers=admin_headers,
        )
        self.assertEqual(created.status_code, 200, created.text)

        login = self.client.post(
            "/api/v1/auth/login", json={"username": "trader", "password": "Password123!"}
        )
        self.assertEqual(login.status_code, 200, login.text)
        user_headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

        wrong_current = self.client.patch(
            "/api/v1/auth/me/password",
            json={"current_password": "wrong-password", "new_password": "NewPassword123!"},
            headers=user_headers,
        )
        self.assertEqual(wrong_current.status_code, 400)

        unchanged = self.client.patch(
            "/api/v1/auth/me/password",
            json={"current_password": "Password123!", "new_password": "Password123!"},
            headers=user_headers,
        )
        self.assertEqual(unchanged.status_code, 400, unchanged.text)
        self.assertEqual(
            unchanged.json()["detail"], "New password must be different from current password"
        )

        changed = self.client.patch(
            "/api/v1/auth/me/password",
            json={"current_password": "Password123!", "new_password": "NewPassword123!"},
            headers=user_headers,
        )
        self.assertEqual(changed.status_code, 200, changed.text)

        still_signed_in = self.client.get("/api/v1/auth/me", headers=user_headers)
        self.assertEqual(still_signed_in.status_code, 200, still_signed_in.text)
        refreshed = self.client.post(
            "/api/v1/auth/refresh", json={"refresh_token": login.json()["refresh_token"]}
        )
        self.assertEqual(refreshed.status_code, 200, refreshed.text)

        old_login = self.client.post(
            "/api/v1/auth/login", json={"username": "trader", "password": "Password123!"}
        )
        self.assertEqual(old_login.status_code, 401)
        new_login = self.client.post(
            "/api/v1/auth/login", json={"username": "trader", "password": "NewPassword123!"}
        )
        self.assertEqual(new_login.status_code, 200, new_login.text)

    def test_user_config_hides_inherited_defaults_and_saves_personal_mcp_capabilities(self):
        admin_tokens = self.setup_admin()
        admin_headers = {"Authorization": f"Bearer {admin_tokens['access_token']}"}
        self.store.set_config_values(
            {
                "llm_api_key": "sk-system-secret",
                "llm_model": "system-model",
                "telegram_bot_token": "telegram-system-secret",
                "longbridge_access_token": "longbridge-system-secret",
                "mcp_servers": {
                    "system": {
                        "transport": "streamable_http",
                        "url": "https://example.com/system-mcp",
                        "headers": {"Authorization": "Bearer system-token"},
                    }
                },
            }
        )
        config_module._config_instance = None

        created = self.client.post(
            "/api/v1/users",
            json={
                "username": "personal",
                "password": "Password123!",
                "display_name": "Personal",
                "roles": ["user"],
            },
            headers=admin_headers,
        )
        self.assertEqual(created.status_code, 200, created.text)
        user_id = created.json()["id"]
        login = self.client.post(
            "/api/v1/auth/login", json={"username": "personal", "password": "Password123!"}
        )
        self.assertEqual(login.status_code, 200, login.text)
        user_headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

        inherited = self.client.get("/api/v1/config", headers=user_headers)
        self.assertEqual(inherited.status_code, 200, inherited.text)
        inherited_body = inherited.json()
        self.assertEqual(inherited_body["llm_model"], "")
        self.assertFalse(inherited_body["has_llm_api_key"])
        self.assertEqual(inherited_body["mcp_servers"], {})
        self.assertFalse(inherited_body["has_telegram_bot_token"])
        self.assertFalse(inherited_body["has_longbridge_access_token"])

        personal_mcp = {
            "mine": {
                "transport": "streamable_http",
                "url": "https://example.com/personal-mcp",
                "headers": {"Authorization": "Bearer personal-token"},
            }
        }
        patched = self.client.patch(
            "/api/v1/config",
            json={
                "app_language": "en",
                "memory_enabled": False,
                "scheduler_enabled": False,
                "llm_model": "personal-model",
                "mcp_servers": personal_mcp,
                "agent_max_steps": 7,
                "agent_max_context_turns": 5,
                "multi_agent_enabled": False,
                "memory_auto_curate_enabled": False,
                "memory_curator_min_importance": 0.55,
                "debug": True,
            },
            headers=user_headers,
        )
        self.assertEqual(patched.status_code, 200, patched.text)
        body = patched.json()
        self.assertEqual(body["app_language"], "en")
        self.assertFalse(body["memory_enabled"])
        self.assertFalse(body["scheduler_enabled"])
        self.assertEqual(body["llm_model"], "personal-model")
        self.assertEqual(body["agent_max_steps"], 7)
        self.assertEqual(body["agent_max_context_turns"], 5)
        self.assertFalse(body["multi_agent_enabled"])
        self.assertFalse(body["memory_auto_curate_enabled"])
        self.assertEqual(body["memory_curator_min_importance"], 0.55)
        self.assertTrue(body["debug"])
        self.assertIn("mine", body["mcp_servers"])
        self.assertIn("memory_enabled", body["personal_config_keys"])
        self.assertIn("mcp_servers", body["personal_config_keys"])
        self.assertIn("agent_max_steps", body["personal_config_keys"])
        self.assertIn("memory_auto_curate_enabled", body["personal_config_keys"])

        self.assertEqual(to_payload(self.store.get_config())["llm_model"], "system-model")
        personal_config = self.store.get_user_config(user_id)
        self.assertEqual(personal_config["llm_model"], "personal-model")
        self.assertFalse(personal_config["memory_enabled"])
        self.assertEqual(personal_config["agent_max_steps"], 7)
        self.assertFalse(personal_config["multi_agent_enabled"])
        self.assertFalse(personal_config["memory_auto_curate_enabled"])
        self.assertEqual(
            personal_config["mcp_servers"]["mine"]["headers"]["Authorization"],
            "Bearer personal-token",
        )

        denied = self.client.patch(
            "/api/v1/config",
            json={"agent_tool_allowlist": ["read_file"], "multi_agent_roles": {}},
            headers=user_headers,
        )
        self.assertEqual(denied.status_code, 403)

    def test_glass_intensity_is_system_wide_and_available_before_sign_in(self):
        status = "/api/v1/auth/setup/status"
        self.assertEqual(self.client.get(status).json()["app_glass_intensity"], 55)
        admin = self.setup_admin()
        headers = {"Authorization": f"Bearer {admin['access_token']}"}
        new_user = self.client.post(
            "/api/v1/users",
            json={"username": "glass-reader", "password": "Password123!", "roles": ["user"]},
            headers=headers,
        )
        self.assertEqual(new_user.status_code, 200)
        reader = self.login_device("glass-reader", "reader-device")
        reader_headers = {"Authorization": f"Bearer {reader['access_token']}"}
        for value in (100, 0, 65):
            saved = self.client.patch(
                "/api/v1/config", json={"app_glass_intensity": value}, headers=headers
            )
            self.assertEqual(saved.status_code, 200, saved.text)
            self.assertNotIn("app_glass_intensity", saved.json()["personal_config_keys"])
            self.assertEqual(self.client.get(status).json()["app_glass_intensity"], value)
            shared = self.client.get("/api/v1/config", headers=reader_headers)
            self.assertEqual(shared.json()["app_glass_intensity"], value)
        for invalid in (-5, 105, 52, True):
            rejected = self.client.patch(
                "/api/v1/config", json={"app_glass_intensity": invalid}, headers=headers
            )
            self.assertEqual(rejected.status_code, 422)
        denied = self.client.patch(
            "/api/v1/config", json={"app_glass_intensity": 35}, headers=reader_headers
        )
        self.assertEqual(denied.status_code, 403)
        self.assertEqual(self.store.get_config()["app_glass_intensity"], 65)

    def test_theme_color_is_personal_for_admin_and_regular_user_and_survives_relogin(self):
        admin = self.setup_admin()
        admin_headers = {"Authorization": f"Bearer {admin['access_token']}"}
        created = self.client.post(
            "/api/v1/users",
            json={"username": "theme-user", "password": "Password123!", "roles": ["user"]},
            headers=admin_headers,
        )
        self.assertEqual(created.status_code, 200, created.text)
        user_id = created.json()["id"]
        user = self.login_device("theme-user", "first-device")
        user_headers = {"Authorization": f"Bearer {user['access_token']}"}

        default = self.client.get("/api/v1/config", headers=user_headers)
        self.assertEqual(default.json()["app_theme_color"], "blue")
        self.assertNotIn("app_theme_color", default.json()["personal_config_keys"])

        # 管理员也只更新自己的主题，不能把个人偏好写成其他账号的系统默认值。
        for color in ("blue", "violet", "teal", "green", "orange", "rose"):
            saved = self.client.patch(
                "/api/v1/config", json={"app_theme_color": color}, headers=admin_headers
            )
            self.assertEqual(saved.status_code, 200, saved.text)
            self.assertEqual(saved.json()["app_theme_color"], color)
            self.assertIn("app_theme_color", saved.json()["personal_config_keys"])
        self.assertNotIn("app_theme_color", to_payload(self.store.get_config()))
        self.assertEqual(
            self.client.get("/api/v1/config", headers=user_headers).json()["app_theme_color"],
            "blue",
        )
        saved = self.client.patch(
            "/api/v1/config", json={"app_theme_color": "teal"}, headers=user_headers
        )
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json()["app_theme_color"], "teal")
        self.assertEqual(self.store.get_user_config(user_id)["app_theme_color"], "teal")

        # 重建 store 和配置缓存，再用另一设备登录，确保恢复来自 SQLite。
        self.store = reset_app_store_for_tests(self.db_path)
        config_module.reset_settings_cache()
        other_device = self.login_device("theme-user", "second-device")
        restored = self.client.get(
            "/api/v1/config",
            headers={"Authorization": f"Bearer {other_device['access_token']}"},
        )
        self.assertEqual(restored.json()["app_theme_color"], "teal")
        self.assertEqual(
            self.client.get("/api/v1/config", headers=admin_headers).json()["app_theme_color"],
            "rose",
        )

    def test_invalid_theme_color_cannot_replace_saved_preference(self):
        admin = self.setup_admin()
        headers = {"Authorization": f"Bearer {admin['access_token']}"}
        self.client.patch("/api/v1/config", json={"app_theme_color": "violet"}, headers=headers)
        for invalid in ("unknown", "", "BLUE", 42, ["teal"]):
            response = self.client.patch(
                "/api/v1/config", json={"app_theme_color": invalid}, headers=headers
            )
            self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(
            self.client.get("/api/v1/config", headers=headers).json()["app_theme_color"],
            "violet",
        )

    def test_chart_indicator_settings_are_personal_and_survive_a_new_device(self):
        admin = {"Authorization": f"Bearer {self.setup_admin()['access_token']}"}
        key = "chart_indicators"
        path = "/api/v1/config"
        self.assertEqual(self.client.get(path, headers=admin).json()[key], {})
        created = self.client.post(
            "/api/v1/users",
            json={"username": "charts", "password": "Password123!", "roles": ["user"]},
            headers=admin,
        )
        self.assertEqual(created.status_code, 200, created.text)
        user = {"Authorization": f"Bearer {self.login_device('charts', 'first')['access_token']}"}
        admin_values = {"BBI": {"params": {"p2": 8, "p4": 30}}}
        user_values = {
            "MACD": {
                "params": {"fast": 8, "slow": 21, "signal": 5},
                "lines": {
                    "macd": {"color": "#122abc"},
                    "macd-signal": {"visible": False},
                    "macd-hist": {"color": "#006600", "negative_color": "#aa0011"},
                },
            },
            "BOLL": {"params": {"multiplier": 1.75}},
        }
        for headers, values in ((admin, admin_values), (user, user_values)):
            response = self.client.patch(path, json={key: values}, headers=headers)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertIn(key, response.json()["personal_config_keys"])
        saved_user = self.client.get(path, headers=user).json()[key]
        saved_admin = self.client.get(path, headers=admin).json()[key]
        self.assertEqual(saved_admin["BBI"]["params"], admin_values["BBI"]["params"])
        self.assertEqual(saved_user["MACD"]["params"], user_values["MACD"]["params"])
        self.assertFalse(saved_user["MACD"]["lines"]["macd-signal"]["visible"])
        self.assertEqual(saved_user["MACD"]["lines"]["macd-hist"]["negative_color"], "#aa0011")
        self.assertEqual(saved_user["BOLL"]["params"]["multiplier"], 1.75)
        self.assertNotIn("BBI", saved_user)
        self.assertNotIn(key, self.store.get_config())
        self.store = reset_app_store_for_tests(self.db_path)
        config_module.reset_settings_cache()
        other = {"Authorization": f"Bearer {self.login_device('charts', 'second')['access_token']}"}
        self.assertEqual(
            self.client.patch(path, json={"app_language": "en"}, headers=other).json()[key],
            saved_user,
        )
        self.assertEqual(self.client.patch(path, json={key: {}}, headers=other).json()[key], {})
        self.assertEqual(self.client.get(path, headers=admin).json()[key], saved_admin)

    def test_invalid_indicator_settings_leave_the_saved_profile_intact(self):
        headers = {"Authorization": f"Bearer {self.setup_admin()['access_token']}"}
        key = "chart_indicators"
        path = "/api/v1/config"
        values = {"RSI": {"params": {"period": 6}, "lines": {}}}
        self.assertEqual(
            self.client.patch(path, json={key: values}, headers=headers).json()[key], values
        )
        for invalid in (
            {"RSI": {"params": {"period": 0}}},
            {"ROC": {"params": {"period": 1001}}},
            {"MA": {"params": {"p1": 2.5}}},
            {"BBI": {"params": {"p4": True}}},
            {"BBIBOLL": {"params": {"multiplier": 0}}},
            {"BOLL": {"params": {"multiplier": "2"}}},
            {"MACD": {"params": {"fast": 26}}},
            {"MACD": {"params": {"fast": 13, "slow": 12}}},
            {"MACD": {"lines": {"macd": {"color": "red"}}}},
            {"MACD": {"lines": {"macd-signal": {"visible": 1}}}},
            {"MACD": {"lines": {"macd": {"negative_color": "#ffffff"}}}},
            {"DMI": {"lines": {"unknown": {"visible": False}}}},
            {"OBV": {"params": {"period": 9}}},
            {"OSC": {"typo": 10}},
            {"unknown": {"params": {}}},
        ):
            with self.subTest(invalid=invalid):
                response = self.client.patch(path, json={key: invalid}, headers=headers)
                self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(self.client.get(path, headers=headers).json()[key], values)

    def test_config_api_masks_sensitive_values(self):
        tokens = self.setup_admin()
        self.store.set_config_values(
            {
                "llm_api_key": "sk-live-secret",
                "telegram_bot_token": "telegram-bot-secret",
                "longbridge_access_token": "lb-access-token",
                "mcp_servers": {
                    "remote": {
                        "transport": "streamable_http",
                        "url": "https://example.com/mcp",
                        "headers": {"Authorization": "Bearer server-token"},
                        "auth": {
                            "type": "header",
                            "name": "X-Api-Key",
                            "value": "mcp-header-secret",
                        },
                    }
                },
            }
        )
        config_module._config_instance = None

        response = self.client.get(
            "/api/v1/config",
            headers={"Authorization": f"Bearer {tokens['access_token']}"},
        )
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        serialized = json.dumps(body, ensure_ascii=False)

        for secret in (
            "sk-live-secret",
            "telegram-bot-secret",
            "lb-access-token",
            "Bearer server-token",
            "mcp-header-secret",
        ):
            self.assertNotIn(secret, serialized)
        self.assertTrue(body["has_llm_api_key"])
        self.assertTrue(body["has_telegram_bot_token"])
        self.assertTrue(body["has_longbridge_access_token"])
        self.assertNotEqual(
            body["mcp_servers"]["remote"]["headers"]["Authorization"], "Bearer server-token"
        )

        patched = self.client.patch(
            "/api/v1/config",
            json={"mcp_servers": body["mcp_servers"]},
            headers={"Authorization": f"Bearer {tokens['access_token']}"},
        )
        self.assertEqual(patched.status_code, 200, patched.text)
        stored = to_payload(self.store.get_config())["mcp_servers"]["remote"]
        self.assertEqual(stored["headers"]["Authorization"], "Bearer server-token")
        self.assertEqual(stored["auth"]["value"], "mcp-header-secret")


if __name__ == "__main__":
    unittest.main()
