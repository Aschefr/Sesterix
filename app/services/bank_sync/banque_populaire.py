# app/services/bank_sync/banque_populaire.py
"""Banque Populaire : lire tout l'historique d'un compte, même long.

L'accès donné par la banque ne dure que quelques minutes et le module woob ne le renouvelle qu'au début de chaque
compte. Un premier relevé (des centaines d'opérations, 25 par page, plusieurs secondes par page) le dépassait : la
banque refusait la page suivante, puis tous les comptes d'après. Ici l'accès est renouvelé entre deux pages, et les
pages sont plus grandes. Les opérations gardent la forme du module : même date, même libellé, même montant.
"""
import json
import logging
from datetime import datetime

logger = logging.getLogger(__name__)

PAGE = 100           # taille demandée ; la banque peut en rendre moins
MODULE_PAGE = 25     # taille du module woob, reprise si la banque refuse la grande
PAGE_TIMEOUT = 60.0  # une grande page peut dépasser les 10 s par défaut


def _renew(browser) -> None:
    """Nouvel accès par la session en cours ; si elle est finie, une seule reconnexion par relevé."""
    try:
        browser.updateBearerForDataConsumptionIfNeeded()
        return
    except Exception as err:
        if getattr(browser, "_sesterix_relogged", False):
            raise
        logger.info(f"[BankSync] Banque Populaire : session finie pendant le relevé, reconnexion ({type(err).__name__})")
    browser._sesterix_relogged = True
    browser.access_token_expire = None
    browser.do_login()
    browser.updateBearerForDataConsumptionIfNeeded()


def _read_page(browser, account, skip: int, take: int) -> list:
    """Une page d'opérations, la plus récente d'abord : la demande du module, seule la taille change."""
    browser.transactions.go(
        params={
            "businessType": "UserProfile",
            "accountIds": str(account._contractPfmId),
            "include": "Merchant",
            "parsedData": '[{"key":"transactionGranularityCode","value":"IN"},{"key":"transactionGranularityCode","value":"ST"}]',
            "skip": skip,
            "take": take,
            "includeDisabledAccounts": "true",
            "ascendingOrder": "false",
            "orderBy": "ByParsedData",
            "parsedDataNameToOrderBy": "accountingDate",
            "useAndSearchForParsedData": "false",
        },
        method="GET",
        headers={
            "Accept": "application/json, text/plain, */*",
            "Authorization": f"Bearer {browser.access_token}",
            "Origin": "https://www.banquepopulaire.fr",
            "Referer": "https://www.banquepopulaire.fr/",
            "Host": "www.rs-ext-bad-ib.banquepopulaire.fr",
            "Sec-Fetch-Dest": "empty",
            "Sec-Fetch-Mode": "cors",
            "Sec-Fetch-Site": "same-site",
        },
        timeout=PAGE_TIMEOUT,
    )
    return json.loads(browser.page.get_raw_json())["data"] or []


def _operation(element: dict):
    from woob.capabilities.bank import Transaction
    operation = Transaction()
    operation.date = datetime.strptime(element["date"], "%Y-%m-%dT%H:%M:%S")
    details = element.get("parsedData") or {}
    operation.label = " - ".join([element["text"]] + [details[key] for key in ("label1", "label2", "label3") if key in details])
    operation.amount = element["amount"]
    return operation


def iter_history(self, account, coming=False):
    """Remplace la lecture du module. `self` est le navigateur du module."""
    take, skip = PAGE, 0
    while True:
        _renew(self)
        try:
            elements = _read_page(self, account, skip, take)
        except Exception as err:
            status = getattr(getattr(err, "response", None), "status_code", None)
            logger.info(f"[BankSync] Banque Populaire : page refusée après {skip} opérations ({type(err).__name__} {status or ''})")
            if status in (401, 403):  # accès retiré avant l'heure annoncée
                self.access_token_expire = None
            elif take == MODULE_PAGE:
                raise
            else:
                take = MODULE_PAGE
            _renew(self)
            elements = _read_page(self, account, skip, take)
        if not elements:
            return
        for element in elements:
            yield _operation(element)
        skip += len(elements)


def install(browser_class) -> None:
    if getattr(browser_class, "_sesterix_history", False) or not hasattr(browser_class, "updateBearerForDataConsumptionIfNeeded"):
        return
    browser_class.iter_history = iter_history
    browser_class._sesterix_history = True
    logger.info("[BankSync] Banque Populaire : lecture longue de l'historique en place.")
