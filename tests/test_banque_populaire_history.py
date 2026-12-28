"""Banque Populaire : l'accès de quelques minutes est renouvelé entre deux pages, et rien ne manque ni ne double."""
import json

import pytest

from app.services.bank_sync import banque_populaire as bp


class Refused(Exception):
    def __init__(self, status):
        super().__init__(f"{status} Client Error")
        self.response = type("Response", (), {"status_code": status})()


class Browser:
    """La banque : `access_pages` pages par accès, `cap` opérations au plus par page."""

    def __init__(self, count, access_pages=99, cap=1000, largest=1000, session_ends=False):
        self.count, self.access_pages, self.cap, self.largest = count, access_pages, cap, largest
        self.session_ends, self.logins, self.renewals, self.requests = session_ends, 0, 0, []
        self.access_token, self.access_token_expire, self.left = None, None, 0
        self.transactions = self.page = self

    def updateBearerForDataConsumptionIfNeeded(self):
        if self.access_token_expire:
            return
        if self.renewals and self.session_ends and not self.logins:
            raise AssertionError()
        self.renewals += 1
        self.access_token = self.access_token_expire = f"jeton{self.renewals}"
        self.left = self.access_pages

    def do_login(self):
        self.logins += 1

    def go(self, params, method, headers, timeout):
        assert headers["Authorization"] == f"Bearer {self.access_token}"
        self.requests.append((params["skip"], params["take"]))
        if params["take"] > self.largest:
            raise Refused(400)
        if not self.left:
            raise Refused(403)
        self.left -= 1
        end = min(self.count, params["skip"] + min(params["take"], self.cap))
        self.data = [{"date": "2026-11-05T00:00:00", "text": f"ACHAT {i}", "amount": -1.5,
                      "parsedData": {"label1": "CB", "label3": "VILLE"}} for i in range(params["skip"], end)]

    def get_raw_json(self):
        return json.dumps({"data": self.data})


ACCOUNT = type("Account", (), {"_contractPfmId": 7})()


def labels(browser):
    return [operation.label for operation in bp.iter_history(browser, ACCOUNT)]


@pytest.mark.parametrize("options", [
    {},                                       # tout va bien
    {"access_pages": 2},                      # l'accès finit en route : la session en redonne un
    {"access_pages": 2, "session_ends": True},  # la session aussi est finie : reconnexion
    {"cap": 25},                              # la banque rend moins que demandé
    {"largest": 25},                          # la banque refuse les grandes pages
    {"largest": 25, "access_pages": 3},
])
def test_whole_history_is_read_once(options):
    assert labels(Browser(330, **options)) == [f"ACHAT {i} - CB - VILLE" for i in range(330)]


def test_large_pages_mean_fewer_requests():
    browser = Browser(800)
    labels(browser)
    assert len(browser.requests) == 9


def test_bank_that_keeps_refusing_is_not_called_in_a_loop():
    browser = Browser(330, access_pages=0, session_ends=True)
    with pytest.raises(Refused):
        labels(browser)
    assert (browser.logins, len(browser.requests)) == (1, 2)


def test_second_login_is_never_tried():
    browser = Browser(330, access_pages=1, session_ends=True)
    browser._sesterix_relogged = True
    with pytest.raises(AssertionError):
        labels(browser)
    assert browser.logins == 0


def test_operation_keeps_the_module_shape():
    operation = next(bp.iter_history(Browser(1), ACCOUNT))
    assert (operation.date.isoformat(), float(operation.amount)) == ("2026-11-05T00:00:00", -1.5)


def test_account_without_operations():
    assert labels(Browser(0)) == []
