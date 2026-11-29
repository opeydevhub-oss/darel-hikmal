/* DAREL HIKMAH — student/parent receipt printing
   Reads only the signed-in user's permitted payment record through RLS. */
(function () {
  "use strict";

  function client() {
    return window.SupabaseClient && window.SupabaseClient.isConfigured()
      ? window.SupabaseClient.getClient() : null;
  }

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (char) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char];
    });
  }

  function naira(kobo) {
    return new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN" })
      .format(Number(kobo || 0) / 100);
  }

  function dateLabel(value) {
    if (!value) return "—";
    var date = new Date(value);
    return isNaN(date.getTime()) ? "—" : date.toLocaleDateString("en-NG", {
      day: "numeric", month: "short", year: "numeric"
    });
  }

  function receiptHtml(payment) {
    var fee = payment.fee_record || {};
    var student = fee.student || {};
    var term = fee.term || {};
    var session = term.academic_sessions && term.academic_sessions.name
      ? term.academic_sessions.name : "";
    var studentName = [student.first_name, student.middle_name, student.last_name]
      .filter(Boolean).join(" ") || "Student";
    var logoUrl = new URL("images/SCHOOL_LOGO.png", window.location.href).href;

    return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Receipt ' +
      esc(payment.reference) +
      '</title><style>*{box-sizing:border-box}body{font-family:Arial,sans-serif;color:#172033;margin:0;padding:32px;background:#fff}.receipt{max-width:720px;margin:0 auto;border:1px solid #d8dee8;padding:34px}.top{text-align:center;border-bottom:2px solid #b99a3b;padding-bottom:20px;margin-bottom:24px}.top img{width:70px;height:70px;object-fit:contain}.top h1{font-size:22px;margin:8px 0 4px}.top p{margin:4px 0;color:#596579;font-size:13px}.tag{display:inline-block;margin-top:14px;padding:7px 13px;border:1px solid #b99a3b;border-radius:20px;font-size:12px;font-weight:700;letter-spacing:1px}.meta{display:flex;justify-content:space-between;gap:16px;margin-bottom:22px;font-size:13px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}.field{padding:12px;border:1px solid #e3e7ee;border-radius:6px}.field small{display:block;color:#687386;margin-bottom:5px}.field strong{font-size:14px;overflow-wrap:anywhere}.amount{margin-top:18px;padding:18px;background:#f7f5ee;border-left:4px solid #b99a3b}.amount small{display:block;color:#687386}.amount strong{font-size:26px}.note{margin-top:22px;font-size:12px;line-height:1.6;color:#596579}.sign{display:flex;justify-content:space-between;margin-top:54px;font-size:12px}.sign span{border-top:1px solid #8a93a3;padding-top:8px;width:42%;text-align:center}.print{display:block;margin:22px auto 0;padding:12px 24px;border:0;border-radius:5px;background:#123066;color:white;font-weight:700;cursor:pointer}@media print{body{padding:0}.receipt{border:0;max-width:none;padding:18mm}.print{display:none}}@media(max-width:560px){body{padding:10px}.receipt{padding:18px}.grid{grid-template-columns:1fr}.meta{display:block}}</style></head><body><main class="receipt"><header class="top"><img src="' +
      esc(logoUrl) + '" alt="School logo"><h1>Darel Hikmah International Academy</h1><p>Education for Positive Change</p><p>No. 66 Zone C Sokale, Duste Alhaji, Abuja, FCT, Nigeria</p><span class="tag">OFFICIAL PAYMENT RECEIPT</span></header><div class="meta"><strong>Receipt No: ' +
      esc(payment.reference) + '</strong><span>Date: ' + esc(dateLabel(payment.paid_at)) +
      '</span></div><h2>Payment details</h2><div class="grid"><div class="field"><small>Student name</small><strong>' + esc(studentName) +
      '</strong></div><div class="field"><small>Admission number</small><strong>' + esc(student.admission_no || "—") +
      '</strong></div><div class="field"><small>Fee category</small><strong>' + esc(fee.fee_type || "School fee") +
      '</strong></div><div class="field"><small>Academic term / session</small><strong>' + esc((term.name || "—") + (session ? " · " + session : "")) +
      '</strong></div><div class="field"><small>Payment method</small><strong>' + esc(payment.method || "—") +
      '</strong></div><div class="field"><small>Bank / transfer reference</small><strong>' + esc(payment.provider_reference || "Not supplied") +
      '</strong></div></div><div class="amount"><small>Amount received</small><strong>' + esc(naira(payment.amount_kobo)) +
      '</strong></div><p class="note">This receipt confirms that the school has recorded the payment shown above. Please keep this receipt for your records. The outstanding balance is calculated from all recorded payments against this fee.</p><div class="sign"><span>School authorised signature</span><span>School stamp</span></div><button class="print" onclick="window.print()">Print receipt</button></main></body></html>';
  }

  function showError(popup, message) {
    if (!popup || popup.closed) return;
    popup.document.open();
    popup.document.write("<!doctype html><html><head><title>Receipt unavailable</title></head><body style='font-family:Arial,sans-serif;padding:24px'><h2>Receipt unavailable</h2><p>" +
      esc(message || "Could not load this receipt. Please try again.") + "</p></body></html>");
    popup.document.close();
  }

  function printReceipt(paymentId) {
    var popup = window.open("", "_blank");
    if (!popup) {
      window.alert("Your browser blocked the receipt window. Allow pop-ups for this school portal and try again.");
      return;
    }
    popup.document.write("<!doctype html><title>Loading receipt</title><p style='font-family:Arial,sans-serif;padding:24px'>Loading receipt…</p>");
    var c = client();
    if (!c) {
      showError(popup, "The school database is not connected.");
      return;
    }

    c.from("payments")
      .select("id,amount_kobo,method,reference,paid_at,provider_reference,status,fee_record:fee_records!inner(id,fee_type,student:students!inner(admission_no,first_name,middle_name,last_name),term:terms(name,academic_sessions(name)))")
      .eq("id", paymentId)
      .eq("status", "recorded")
      .single()
      .then(function (result) {
        if (result.error || !result.data) throw new Error(result.error && result.error.message || "This receipt could not be found.");
        popup.document.open();
        popup.document.write(receiptHtml(result.data));
        popup.document.close();
        popup.focus();
      })
      .catch(function (error) {
        showError(popup, error.message);
      });
  }

  document.addEventListener("click", function (event) {
    var button = event.target.closest("[data-print-fee-receipt]");
    if (!button) return;
    event.preventDefault();
    printReceipt(button.getAttribute("data-print-fee-receipt"));
  });
})();
