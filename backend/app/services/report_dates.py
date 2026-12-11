"""Shared Odoo daily-report predicates (timestamps are stored as UTC)."""

def payment_day_sql(supervisor=False):
    created = "(pr.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date"
    if supervisor:
        return created + " AND (pr.confirm_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date"
    return created + " AND pr.approve_date IS NOT NULL"


def revenue_day_sql():
    return "((rr.create_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date OR (rr.write_date AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa')::date = :report_date)"


def payment_lines_sql(supervisor=False):
    # A request contributes its lines OR its header, never both.
    return f"""
        SELECT pr.trip_id, pr.name AS request_name,
               COALESCE(prl.item, pr.name) AS item, COALESCE(prl.description, '') AS description,
               COALESCE(prl.quantity, 1) AS quantity,
               COALESCE(prl.amount, pr.amount_birr, pr.amount, 0) AS amount,
               CASE WHEN prl.id IS NOT NULL
                    THEN COALESCE(prl.total, prl.amount * COALESCE(prl.quantity, 1), 0)
                    ELSE COALESCE(pr.amount_birr, pr.amount, 0) END AS total
        FROM payment_request pr
        LEFT JOIN payment_request_line prl ON prl.payment_request_id = pr.id
        WHERE {payment_day_sql(supervisor)}
    """
