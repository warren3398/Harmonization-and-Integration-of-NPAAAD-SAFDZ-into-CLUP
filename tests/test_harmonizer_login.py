import app as module
from werkzeug.security import generate_password_hash


def test_harmonizer_requires_login_for_page_and_processing_routes():
    client = module.app.test_client()
    assert client.get("/eo79").status_code == 200
    for path in ("/", "/harmonizer", "/elu-review/example", "/download/example"):
        response = client.get(path)
        assert response.status_code == 302
        assert response.location.startswith("/login?")
    for path in ("/api/gis-status", "/progress/example"):
        assert client.get(path).status_code == 401
    for path in ("/inspect", "/process_start"):
        assert client.post(path).status_code == 401


def test_valid_password_opens_harmonizer_until_logout(monkeypatch):
    monkeypatch.setattr(module, "LOGIN_USERNAME", "test-operator")
    monkeypatch.setattr(module, "LOGIN_PASSWORD_HASH", generate_password_hash("test-password", method="pbkdf2:sha256:1000"))
    client = module.app.test_client()
    response = client.post("/login", data={"username": "test-operator", "password": "incorrect"})
    assert b"Invalid username or password" in response.data
    assert client.get("/harmonizer").status_code == 302
    response = client.post("/login", data={"username": "test-operator", "password": "test-password"})
    assert response.location == "/harmonizer"
    assert client.get("/harmonizer").status_code == 200
    client.get("/logout")
    assert client.get("/harmonizer").status_code == 302


def test_portal_login_returns_to_homepage(monkeypatch):
    monkeypatch.setattr(module, "LOGIN_USERNAME", "test-operator")
    monkeypatch.setattr(module, "LOGIN_PASSWORD_HASH", generate_password_hash("test-password", method="pbkdf2:sha256:1000"))
    client = module.app.test_client()
    page = client.get("/", follow_redirects=True)
    assert b"ALMED GIS Tools Portal" in page.data
    response = client.post("/login", data={"username": "test-operator", "password": "test-password", "next": "/"})
    assert response.location == "/"
    assert client.get("/").status_code == 200
    assert client.get("/harmonizer").status_code == 200
    client.get("/logout")
    assert client.get("/").status_code == 302


def test_temporary_access_requires_admin_and_expires_active_sessions(monkeypatch):
    import re
    from types import SimpleNamespace

    started = 1_800_000_000
    duration = 3 * 86400
    clock = SimpleNamespace(time=lambda: started)
    monkeypatch.setattr(module, "time", clock)
    monkeypatch.setattr(module, "ADMIN_USERNAME", "owner@example.test")
    monkeypatch.setattr(module, "ADMIN_PASSWORD_HASH", generate_password_hash("admin-password"))
    monkeypatch.setattr(module, "LOGIN_USERNAME", "operator")
    monkeypatch.setattr(module, "LOGIN_PASSWORD_HASH", generate_password_hash("ordinary-password"))
    admin = module.app.test_client()
    guest = module.app.test_client()
    route = "/admin/temporary-access"

    assert guest.get(route).status_code == 302
    assert guest.post("/login", data={"username": "operator", "password": "ordinary-password"}).status_code == 302
    assert guest.get(route).status_code == 403
    guest.get("/logout")

    assert admin.post("/login", data={"username": "owner@example.test", "password": "admin-password"}).status_code == 302
    assert b"Temporary Access" in admin.get("/").data
    assert admin.get(route).status_code == 200
    assert admin.post(route, data={"days": "3"}).status_code == 400
    with admin.session_transaction() as admin_session:
        csrf_token = admin_session["temporary_access_csrf"]
    invalid = admin.post(route, data={"days": "0", "csrf_token": csrf_token})
    assert b"Enter a whole number" in invalid.data
    issued = admin.post(route, data={"days": "3", "csrf_token": csrf_token})
    assert issued.status_code == 200
    username = re.search(rb'id="username"[^>]*value="([^"]+)"', issued.data)[1].decode()
    password = re.search(rb'id="password"[^>]*value="([^"]+)"', issued.data)[1].decode()

    credentials = {"username": username, "password": password}
    assert b"Invalid username or password" in guest.post("/login", data={**credentials, "password": "wrong"}).data
    clock.time = lambda: started + duration - 1
    assert guest.post("/login", data=credentials).status_code == 302
    assert guest.get("/harmonizer").status_code == 200
    assert guest.get(route).status_code == 403

    clock.time = lambda: started + duration
    assert guest.get("/harmonizer").status_code == 302
    assert guest.get("/api/gis-status").status_code == 401
    assert b"Invalid username or password" in guest.post("/login", data=credentials).data
    assert admin.get(route).status_code == 200
