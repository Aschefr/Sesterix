"""
app/services/chat/chat_briefing.py — Générateur de briefing financier en temps réel (Dossier Situation)
injecté dynamiquement dans le prompt système pour donner à l'IA une vision immédiate et chiffrée.
"""
from datetime import date, timedelta
import calendar
import logging
from sqlalchemy.orm import Session
from sqlalchemy import func

from app.models import Account, Transaction
from app.services.finance_engine import calculate_balances, get_net_worth, get_main_account, get_base_currency

logger = logging.getLogger(__name__)


def generate_financial_briefing(db: Session, role: str = 'advisor', user_name: str = None, session_id: int = None) -> str:
    """
    Génère un briefing financier synthétique et dense à partir des données réelles de la base SQLite.
    Ce briefing est injecté directement dans le system prompt pour ancrer l'IA dans la réalité de l'utilisateur.
    """
    if db is None:
        return ""

    try:
        today = date.today()
        base_curr = get_base_currency(db)
        
        # 1. Accounts & Net Worth
        accounts = db.query(Account).filter(Account.is_closed == False).all()
        if not accounts:
            return "No accounts configured yet."

        balances_reconciled = calculate_balances(db, only_reconciled=True)
        balances_projected = calculate_balances(db, end_date=today, only_reconciled=False)
        total_net_worth = get_net_worth(db, only_reconciled=True, precomputed_balances=balances_reconciled)

        main_acc = get_main_account(db)
        main_acc_name = main_acc.name if main_acc else "main account"
        main_acc_bal = balances_reconciled.get(main_acc.id, 0.0) if main_acc else 0.0

        from app.services.chat import figures
        split = figures.split_accounts(db, balances_reconciled, main_acc)
        savings_accounts = split["savings"]
        secondary_checking_accounts = split["secondary"]
        liquid_savings_total = split["available_savings"]
        savings_detail_str = ", ".join(f"{a.name}: {balances_reconciled.get(a.id, 0.0):.2f} {base_curr}" for a in savings_accounts) if savings_accounts else "None"
        sec_detail_str = ", ".join(f"{a.name}: {balances_reconciled.get(a.id, 0.0):.2f} {base_curr}" for a in secondary_checking_accounts) if secondary_checking_accounts else None

        # 2. Reste à Vivre & Paycheck
        period = figures.pay_period(db, today)
        next_pay_date = period["next_pay_date"]
        pay_amount = period["pay_amount"]
        rtl = period["rest_to_live"]
        days_until_paycheck = period["days_until_paycheck"]
        daily_budget = period["daily_budget"]

        # Overdraft: only genuine unmitigated overdrafts before next paycheck count as real
        od = figures.overdraft(db, next_pay_date)
        od_warning = od["warning"]
        has_real_overdraft = od["real"]
        is_covered_overdraft = od["covered"]
        is_after_pay_overdraft = od["after_pay"]

        # Recommended Bridge Transfer (deficit + vital daily living buffer), only for a real deficit before payday
        rec_bridge_transfer = figures.bridge_transfer(rtl, od, liquid_savings_total, days_until_paycheck)

        # 3. Savings Reserved (Tirelires)
        piggy = figures.piggy_banks(db)
        savings_total = piggy["total"]
        active_savings_goals = piggy["goals"]

        # 4. Monthly averages, same figures and window as the Cockpit
        avg = figures.averages(db, figures.cockpit_lookback(db))
        avg_monthly_income = avg["income"]
        avg_monthly_exp = avg["expenses"]
        avg_savings_rate = avg["savings_rate"]
        avg_window = avg["label"]

        # 4b. Next pay period, the Cockpit forecast (same simulator, same settings)
        next_period_line = None
        try:
            fc3 = figures.forecast(db, 3, today)
            np_ = fc3["next_period"]
            if np_:
                span = f" {np_['start']} to {np_['end']}" if np_.get("start") else ""
                parts = [f"{label} {np_[k]:.2f}" for k, label in (("income_pay", "the pay that opens it"),
                         ("income_planned", "planned incomes (entered or recurring)"), ("income_usual", "usual other receipts"))
                         if abs(np_[k]) >= 0.01]
                items = sorted(np_.get("fixed_items") or [], key=lambda x: -x["amount"])
                def _item(x):
                    when = f" on {x['date']}" if x.get("date") else (f" day {x['day']}" if x.get("day") else "")
                    freq = x.get("frequency") or ""
                    rare = next((w for w in ("yearly", "annual", "semi", "quarter", "trimestr", "bimestr") if w in freq), None)
                    return f"'{x['description']}' {x['amount']:.2f}{when}" + (f" ({freq})" if rare else "")
                shown = ", ".join(_item(x) for x in items[:8])
                more = f", and {len(items) - 8} smaller ones" if len(items) > 8 else ""
                next_period_line = "\n".join([
                    f"• Next Pay Period{span} (« {np_['label']} » on the Cockpit, same forecast): a pay period lives on ONE pay, "
                    f"the one that opens it.",
                    f"  - Income {np_['income']:.2f} {base_curr} ({' + '.join(parts) or 'none'}).",
                    f"  - Fixed charges {np_['fixed']:.2f} {base_curr}" + (f": {shown}{more}." if shown else "."),
                    f"  - Left after fixed charges (income − fixed charges): {np_['income'] - np_['fixed']:.2f} {base_curr} "
                    f"for day-to-day spending, estimated at {np_['variable']:.2f} {base_curr} → net {np_['net']:+.2f} {base_curr}.",
                    f"  - Treasury (all accounts) {np_['end_balance']:.2f} {base_curr} on {np_.get('end') or 'the end of the period'}, "
                    f"the eve of the following pay.",
                ])
        except Exception as e:
            fc3 = None
            logger.warning(f"[Briefing] Cockpit forecast unavailable: {e}")

        # 5. Current Month to Date Spent
        start_of_month = date(today.year, today.month, 1)
        cur_month_txs = db.query(Transaction).filter(
            Transaction.date_operation >= start_of_month,
            Transaction.date_operation <= today,
            (Transaction.is_skipped == False) | (Transaction.is_skipped == None),
            Transaction.counted_cross_profile()
        ).all()
        cur_month_income = sum(t.amount for t in cur_month_txs if t.type == "income")
        cur_month_exp = sum(t.amount for t in cur_month_txs if t.type in ("expense_var", "expense_fixed"))

        # 6. Budget Envelopes Status Highlights (current period of the Budgets screen: the pay cycle)
        b_status = figures.envelopes(db, 0)
        b_period = b_status.get("period") or {}
        envelope_period = f" (period {b_period.get('start')} to {b_period.get('end')}, as on the Budgets screen)" if b_period.get("start") else ""
        all_active_envelopes = []
        for b in b_status.get("budgets", []):
            if b.get("envelope_type") != "savings":
                bid = b.get("id")
                bname = b.get("name")
                bamt = b.get("budget_amount", 0.0)
                is_yearly = (b.get("period") == "yearly")
                period_tag = " [Annuel/Exercice]" if is_yearly else ""
                # Dépensé à ce jour, reste et prévus comme l'écran Budgets (« Reste X € · Y € prévus ») : sans eux,
                # le modèle inventait « 0 € dépensé »
                exp_val = float(b.get("spent_to_date", b.get("expenses", 0.0)) or 0.0)
                planned_val = float(b.get("planned") or 0.0)
                left_val = bamt - exp_val
                planned_txt = f", {planned_val:.0f} more planned" if planned_val >= 0.5 else ""
                all_active_envelopes.append(f'"{bname}"{period_tag} [ID #{bid}] (spent {exp_val:.0f} / {bamt:.0f} {base_curr}, left {left_val:.0f}{planned_txt})')

        # 7. Le point de la période, tel que le Cockpit l'affiche (faits calculés, sans IA)
        try:
            from app.routers.home_point import build as build_point
            point = build_point(db, "fr")
            point_summary = point["summary"]
            cycle_fc = (point["facts"].get("forecast") or {}) if point["facts"].get("forecast") else {}
        except Exception as e:
            logger.warning(f"[Briefing] Point de la période indisponible : {e}")
            point_summary = "Unavailable."
            cycle_fc = {}
        # Solde prévu la veille de la paie (tuile « Fin de cycle » du Cockpit) : dépenses courantes comprises, au rythme
        # habituel. Le reste à vivre ne les compte pas : sans cette ligne, le modèle lisait « pas de découvert » et
        # taisait un cycle qui finit dans le négatif
        cycle_end = cycle_fc.get("end_balance") if cycle_fc.get("pay_cycle") else None
        cycle_short = cycle_end is not None and cycle_end < 0

        # --- Build Universal Base Briefing ---
        lines = [
            "=== LIVE USER FINANCIAL SITUATION & DOSSIER (REAL-TIME DB SNAPSHOT) ===",
            f"• Current Date: {today.isoformat()}",
            f"• Base Currency: {base_curr}",
            f"• Reconciled Net Worth: {total_net_worth:.2f} {base_curr} across {len(accounts)} accounts.",
            f"• Main Account ({main_acc_name}): Reconciled {main_acc_bal:.2f} {base_curr} | Projected Today: {balances_projected.get(main_acc.id, 0.0):.2f} {base_curr}.",
            f"• Available Liquid Savings & Reserve (Épargne disponible): {liquid_savings_total:.2f} {base_curr} (Total tous livrets d'épargne confondus — Détail par livret: {savings_detail_str}). NOTE: Never attribute this combined total to a single account; cite each account's exact balance when naming it.",
        ]

        if sec_detail_str:
            lines.append(f"• Secondary Accounts: {sec_detail_str}.")

        lines.extend([
            f"• Left to live (« reste à vivre » in French): {rtl:.2f} {base_curr} available on main account until next paycheck ({days_until_paycheck} days remaining).",
            f"• Next Scheduled Paycheck: {next_pay_date} ({pay_amount:.2f} {base_curr}).",
        ])

        # Upcoming scheduled debits before next paycheck (top upcoming outflows)
        try:
            from app.services.chat.tools.read_tools import get_upcoming_expenses_tool
            up_info = get_upcoming_expenses_tool(db, days=max(1, days_until_paycheck), sort_by="amount")
            up_before = up_info.get("upcoming_expenses_before_paycheck", [])
            if up_before:
                top_up_str = ", ".join(f"'{x['description']}' ({x['amount']:.2f} {base_curr} le {x['date']})" for x in up_before[:3])
                tot_up = sum(x["amount"] for x in up_before)
                lines.append(f"• Upcoming Scheduled Bank Debits before Payday ({next_pay_date}): {top_up_str} (Total {len(up_before)} debits: {tot_up:.2f} {base_curr}).")
        except Exception as e:
            logger.debug(f"[Briefing] Erreur calcul dépenses à venir: {e}")

        if rtl > 0:
            lines.append(f"• Daily Spending Ceiling: ~{daily_budget:.2f} {base_curr}/day.")
        else:
            lines.append(f"• Daily Spending Ceiling on Checking Account: 0.00 {base_curr}/day (Checking account cash flow deficit until paycheck. Liquid savings must be used to bridge daily essentials).")
        if cycle_end is not None:
            scope = cycle_fc.get("account") or "all accounts"
            lines.append(
                f"• End of this pay cycle (Cockpit « Fin de cycle », {scope}): projected balance {cycle_end:.2f} {base_curr} on the eve of the pay, "
                f"everyday spending included at the usual pace. The left to live counts scheduled debits only, not everyday spending"
                + (f": at the usual pace it does not last until payday, about {abs(cycle_end):.0f} {base_curr} short." if cycle_short else ".")
            )

        if has_real_overdraft:
            od_neg = abs(od_warning.get("with_income_risk_amount", od_warning.get("projected_balance", 0.0)))
            lines.append(f"• Overdraft Risk Alert: Projected negative balance of -{od_neg:.2f} {base_curr} on {od_warning.get('date')} (trigger operation: '{od_warning.get('transaction_description', '')}').")
        elif is_after_pay_overdraft:
            lines.append(f"• Overdraft Status: No projected overdraft before next paycheck ({next_pay_date}). Note: Charge '{od_warning.get('transaction_description', '')}' occurs on {od_warning.get('date')} after next payday ({next_pay_date}); incoming paycheck of {pay_amount:.2f} {base_curr} funds the account beforehand" + (" (scheduled debits only: see the end of this pay cycle above)." if cycle_short else ", leaving a comfortable balance."))
        elif is_covered_overdraft:
            lines.append(f"• Overdraft Status: No unmitigated overdraft before next paycheck ({next_pay_date}). Temporary cash dip without receipts on {od_warning.get('date')} is fully absorbed by planned income (+{od_warning.get('planned_income_before_risk', 0.0):.2f} {base_curr}, projected net balance: +{od_warning.get('projected_balance_with_income', 0.0):.2f} {base_curr}).")
        else:
            lines.append(f"• Overdraft Status: No projected overdraft before next paycheck ({next_pay_date})"
                         + (" from scheduled debits alone: see the end of this pay cycle above." if cycle_short else "."))

        if rec_bridge_transfer:
            lines.append(
                f"• Recommended Bridge Transfer (Virement de précaution): ~{rec_bridge_transfer['amount']} {base_curr} from liquid savings ({savings_detail_str}) to checking account ({main_acc_name}). "
                f"Breakdown: {rec_bridge_transfer['deficit_covered']:.2f} {base_curr} to cover checking account deficit/overdraft + ~{rec_bridge_transfer['vital_buffer']:.0f} {base_curr} vital living buffer (~{rec_bridge_transfer['vital_daily']:.0f} {base_curr}/day over {rec_bridge_transfer['days']} days until payday). "
                f"Reversible: Re-transfer to replenish savings once paycheck of {pay_amount:.2f} {base_curr} arrives on {next_pay_date}."
            )

        # Check for recent bridge transfers from savings to checking during the current pay period
        bridge_cutoff = today - timedelta(days=20)
        savings_account_ids = [a.id for a in savings_accounts]
        recent_bridge_tx = None
        if savings_account_ids:
            recent_bridge_tx = db.query(Transaction).filter(
                Transaction.type == "transfer",
                Transaction.from_account_id.in_(savings_account_ids),
                Transaction.date_operation >= bridge_cutoff,
                Transaction.date_operation <= today
            ).order_by(Transaction.date_operation.desc()).first()

        if recent_bridge_tx:
            from_acc_obj = db.query(Account).filter(Account.id == recent_bridge_tx.from_account_id).first()
            to_acc_obj = db.query(Account).filter(Account.id == recent_bridge_tx.to_account_id).first()
            from_acc_name = from_acc_obj.name if from_acc_obj else "savings account"
            to_acc_name = to_acc_obj.name if to_acc_obj else "checking account"

            p_dt = None
            try:
                # predict_next_paycheck renvoie une date (ou une chaîne ISO selon l'appelant)
                p_dt = next_pay_date if isinstance(next_pay_date, date) else date.fromisoformat(str(next_pay_date))
                day_after_pay = (p_dt + timedelta(days=1)).isoformat()
            except Exception:
                day_after_pay = next_pay_date

            # Check if there is already a scheduled return transfer
            # Specific return criteria: description references restitution/reconstitution, or matching amount near next payday
            candidate_returns = db.query(Transaction).filter(
                Transaction.type == "transfer",
                Transaction.from_account_id == recent_bridge_tx.to_account_id,
                Transaction.to_account_id == recent_bridge_tx.from_account_id,
                Transaction.date_operation >= today
            ).all()

            return_tx = None
            for cand in candidate_returns:
                desc_lower = (cand.description or "").lower()
                is_explicit = any(k in desc_lower for k in ["reconstitution", "restitution", "retour", "remboursement"])
                matches_amt = abs((cand.amount or 0.0) - recent_bridge_tx.amount) < 0.01
                if is_explicit or (matches_amt and p_dt and cand.date_operation <= p_dt + timedelta(days=5)):
                    return_tx = cand
                    break

            if not return_tx:
                lines.append(
                    f"• Pending Savings Restitution: A bridge transfer of {recent_bridge_tx.amount:.2f} {base_curr} was recorded from {from_acc_name} to {to_acc_name}. "
                    f"No return transfer is scheduled yet. Return transfer to offer (record it only if the user agrees): from {to_acc_name} to {from_acc_name}, {recent_bridge_tx.amount:.2f} {base_curr}, on {day_after_pay} (day after the next paycheck)."
                )
            else:
                lines.append(
                    f"• Scheduled Savings Restitution: Return transfer of {return_tx.amount:.2f} {base_curr} from {to_acc_name} back to {from_acc_name} is already scheduled on {return_tx.date_operation}."
                )

        lines.extend([
            f"• Savings Buffer in Budgets (Tirelires): {savings_total:.2f} {base_curr} reserved (accessible on account in emergency).",
            f"• {avg_window} Monthly Averages (as on the Cockpit): Income {avg_monthly_income:.2f} {base_curr} | Expenses {avg_monthly_exp:.2f} {base_curr} | Savings Rate: {avg_savings_rate:.1f}%.",
            f"• Current Month to Date (Day {today.day}): Spent {cur_month_exp:.2f} {base_curr} | Received {cur_month_income:.2f} {base_curr}."
        ])
        if next_period_line:
            lines.append(next_period_line)

        # Une seule liste, avec le reste de chaque enveloppe : la liste « sous pression » (>= 80 %) faisait des enveloppes
        # le sujet de chaque réponse et une enveloppe à 89 % passait pour dépassée
        if all_active_envelopes:
            lines.append(f"• Budget Envelopes, for reference only (spending ceilings set by the user: bring them up only when the user talks about envelopes or asks for a budget review; an envelope is over only when spent exceeds its limit){envelope_period}: {', '.join(all_active_envelopes)}.")
        else:
            lines.append("• Budget Envelopes: none active.")

        if active_savings_goals:
            goals_str = ", ".join(f"{g['name']} ({g['saved']:.0f}/{g['target']:.0f} {base_curr} - {g['pct']}%)" for g in active_savings_goals[:3])
            lines.append(f"• Active Savings Goals: {goals_str}.")

        # Les faits mémorisés sont ajoutés par le prompt, filtrés par utilisateur et par conversation

        lines.append(f"• Period summary shown on the Cockpit (« Le point »): {point_summary}")

        # --- Le même résumé pour tous les rôles : le rôle ne change que la mission et les actions permises ---
        disposable_monthly = max(0.0, avg_monthly_income - avg_monthly_exp)
        max_debt_cap = figures.borrowing_ceiling(avg_monthly_income)
        lines.append(f"• Project capacity: disposable ~{disposable_monthly:.2f} {base_curr}/mo | 33% borrowing ceiling ~{max_debt_cap:.2f} {base_curr}/mo (safety cushion: the available liquid savings above).")
        com = figures.commitments(db)
        lines.append(f"• Recurring expenses: {com['count']} active, {com['monthly_equivalent_total']:.2f} {base_curr}/mo in monthly equivalent (a yearly charge counts for 1/12). Subscriptions and price increases need a lookup.")
        six_months_ago = today - timedelta(days=180)
        cat_txs = db.query(Transaction.category, func.sum(Transaction.amount)).filter(
            Transaction.date_operation >= six_months_ago,
            Transaction.date_operation <= today,
            Transaction.type.in_(("expense_var", "expense_fixed")),
            (Transaction.is_skipped == False) | (Transaction.is_skipped == None)
        ).group_by(Transaction.category).order_by(func.sum(Transaction.amount).desc()).limit(5).all()
        if cat_txs:
            top_cats = ", ".join(f"{c[0] or 'Sans catégorie'}: ~{c[1]/6.0:.0f} {base_curr}/mo" for c in cat_txs)
            lines.append(f"• Top spending categories (6-month average): {top_cats}.")
        try:
            fc_months = (fc3 or {}).get("months") or []
            if fc_months:
                lines.append(f"• Cockpit projection: treasury balance (all accounts) {fc_months[-1]['calendar_end_balance']:.2f} {base_curr} at the end of {fc_months[-1]['label']} (3 months) | daily variable rate {(fc3 or {}).get('daily_variable', 0.0):.2f} {base_curr}/day.")
        except Exception as e:
            logger.warning(f"[Briefing] Projection line unavailable: {e}")
        unrec_past = db.query(Transaction).filter(
            Transaction.reconciliation_date == None,
            Transaction.counted_cross_profile(),
            Transaction.date_operation < today
        ).count()
        unrec_old = db.query(Transaction).filter(
            Transaction.reconciliation_date == None,
            Transaction.counted_cross_profile(),
            Transaction.date_operation < today - timedelta(days=30)
        ).count()
        uncat_count = db.query(Transaction).filter(
            (Transaction.category == None) | (Transaction.category == "") | (Transaction.category == "Sans catégorie")
        ).count()
        lines.append(f"• Data upkeep: {unrec_past} past operations not reconciled ({unrec_old} older than 30 days) | {uncat_count} uncategorised operations.")

        lines.append("=== END LIVE DOSSIER ===")
        return "\n".join(lines)

    except Exception as e:
        logger.error(f"[generate_financial_briefing] Error generating briefing: {e}", exc_info=True)
        return ""
