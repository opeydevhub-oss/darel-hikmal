/* DAREL HIKMAH — manual fees and receipts
   Admin-only UI. All payment validation and receipt numbering are enforced
   by the record_manual_payment Postgres function; this file never handles keys. */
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

  function fullName(student) {
    return [student && student.first_name, student && student.middle_name, student && student.last_name]
      .filter(Boolean).join(" ") || "Student";
  }

  function statusFor(fee, paid) {
    if (fee.status === "waived") return "Waived";
    if (paid >= Number(fee.amount_due_kobo || 0)) return "Paid";
    return paid > 0 ? "Partially paid" : "Unpaid";
  }

  function paymentTotals(payments) {
    return (payments || []).filter(function (p) { return p.status === "recorded"; })
      .reduce(function (sum, p) { return sum + Number(p.amount_kobo || 0); }, 0);
  }

  function loadData() {
    var c = client();
    if (!c) return Promise.reject(new Error("The school database is not connected."));
    return Promise.all([
      c.from("students").select("id,admission_no,first_name,middle_name,last_name,status,deleted_at")
        .order("first_name"),
      c.from("terms").select("id,name,session_id,is_current,academic_sessions(name)")
        .order("start_date", { ascending: false }),
      c.from("fee_records").select("id,student_id,term_id,fee_type,amount_due_kobo,status,due_date,created_at,archived_at")
        .order("created_at", { ascending: false }),
      c.from("payments").select("id,fee_record_id,amount_kobo,method,reference,paid_at,status,provider_reference")
        .order("paid_at", { ascending: false })
    ]).then(function (results) {
      var failed = results.find(function (r) { return r && r.error; });
      if (failed) throw new Error(failed.error.message || "Could not load fee records.");
      var allStudents = results[0].data || [];
      // Keep archived pupils available for historical receipts, but not for new fees.
      var students = allStudents.filter(function (student) { return !student.deleted_at; });
      var terms = results[1].data || [];
      var fees = results[2].data || [];
      var payments = results[3].data || [];
      var studentMap = {}, termMap = {}, paymentsByFee = {};
      allStudents.forEach(function (s) { studentMap[s.id] = s; });
      terms.forEach(function (t) { termMap[t.id] = t; });
      payments.forEach(function (p) {
        (paymentsByFee[p.fee_record_id] = paymentsByFee[p.fee_record_id] || []).push(p);
      });
      var archivedFees = fees.filter(function (fee) {
        var student = studentMap[fee.student_id];
        return !!fee.archived_at || !student || !!student.deleted_at;
      });
      fees = fees.filter(function (fee) {
        var student = studentMap[fee.student_id];
        return !fee.archived_at && !!student && !student.deleted_at;
      });
      fees = fees.map(function (fee) {
        var paid = paymentTotals(paymentsByFee[fee.id]);
        return Object.assign({}, fee, {
          student: studentMap[fee.student_id] || null,
          term: termMap[fee.term_id] || null,
          payments: paymentsByFee[fee.id] || [],
          paid_kobo: paid,
          balance_kobo: Math.max(0, Number(fee.amount_due_kobo || 0) - paid),
          computed_status: statusFor(fee, paid)
        });
      });
      archivedFees = archivedFees.map(function (fee) {
        var paid = paymentTotals(paymentsByFee[fee.id]);
        return Object.assign({}, fee, {
          student: studentMap[fee.student_id] || null,
          term: termMap[fee.term_id] || null,
          payments: paymentsByFee[fee.id] || [],
          paid_kobo: paid,
          balance_kobo: Math.max(0, Number(fee.amount_due_kobo || 0) - paid),
          computed_status: statusFor(fee, paid)
        });
      });
      return { students: students, terms: terms, fees: fees, archivedFees: archivedFees };
    });
  }

  function receiptHtml(receipt, fee, student, term, payment) {
    var name = fullName(student);
    var logoUrl = new URL("images/SCHOOL_LOGO.png", window.location.href).href;
    var session = term && term.academic_sessions && term.academic_sessions.name
      ? term.academic_sessions.name : "";
    return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Receipt ' +
      esc(receipt.receipt_number || payment.reference) +
      '</title><style>*{box-sizing:border-box}body{font-family:Arial,sans-serif;color:#172033;margin:0;padding:32px;background:#fff}.receipt{max-width:720px;margin:0 auto;border:1px solid #d8dee8;padding:34px}.top{text-align:center;border-bottom:2px solid #b99a3b;padding-bottom:20px;margin-bottom:24px}.top img{width:70px;height:70px;object-fit:contain}.top h1{font-size:22px;margin:8px 0 4px}.top p{margin:4px 0;color:#596579;font-size:13px}.tag{display:inline-block;margin-top:14px;padding:7px 13px;border:1px solid #b99a3b;border-radius:20px;font-size:12px;font-weight:700;letter-spacing:1px}.receipt h2{font-size:18px;margin:0 0 18px}.meta{display:flex;justify-content:space-between;gap:16px;margin-bottom:22px;font-size:13px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}.field{padding:12px;border:1px solid #e3e7ee;border-radius:6px}.field small{display:block;color:#687386;margin-bottom:5px}.field strong{font-size:14px;overflow-wrap:anywhere}.amount{margin-top:18px;padding:18px;background:#f7f5ee;border-left:4px solid #b99a3b}.amount small{display:block;color:#687386}.amount strong{font-size:26px}.note{margin-top:22px;font-size:12px;line-height:1.6;color:#596579}.sign{display:flex;justify-content:space-between;margin-top:54px;font-size:12px}.sign span{border-top:1px solid #8a93a3;padding-top:8px;width:42%;text-align:center}.print{display:block;margin:22px auto 0;padding:12px 24px;border:0;border-radius:5px;background:#123066;color:white;font-weight:700;cursor:pointer}@media print{body{padding:0}.receipt{border:0;max-width:none;padding:18mm}.print{display:none}}@media(max-width:560px){body{padding:10px}.receipt{padding:18px}.grid{grid-template-columns:1fr}.meta{display:block}}</style></head><body><main class="receipt"><header class="top"><img src="' + esc(logoUrl) + '" alt="School logo"><h1>Darel Hikmah International Academy</h1><p>Education for Positive Change</p><p>No. 66 Zone C Sokale, Duste Alhaji, Abuja, FCT, Nigeria</p><span class="tag">OFFICIAL PAYMENT RECEIPT</span></header><div class="meta"><strong>Receipt No: ' +
      esc(receipt.receipt_number || payment.reference) + '</strong><span>Date: ' + esc(dateLabel(payment.paid_at)) +
      '</span></div><h2>Payment details</h2><div class="grid"><div class="field"><small>Student name</small><strong>' + esc(name) +
      '</strong></div><div class="field"><small>Admission number</small><strong>' + esc(student && student.admission_no || "—") +
      '</strong></div><div class="field"><small>Fee category</small><strong>' + esc(fee.fee_type) +
      '</strong></div><div class="field"><small>Academic term / session</small><strong>' + esc((term && term.name || "—") + (session ? " · " + session : "")) +
      '</strong></div><div class="field"><small>Payment method</small><strong>' + esc(payment.method) +
      '</strong></div><div class="field"><small>Bank / transfer reference</small><strong>' + esc(payment.provider_reference || "Not supplied") +
      '</strong></div></div><div class="amount"><small>Amount received</small><strong>' + esc(naira(payment.amount_kobo)) +
      '</strong></div><p class="note">This receipt confirms that the school has recorded the payment shown above. Please keep this receipt for your records. The payment balance shown on the student&#39;s portal is based on all recorded payments against this fee.</p><div class="sign"><span>School authorised signature</span><span>School stamp</span></div><button class="print" onclick="window.print()">Print receipt</button></main></body></html>';
  }

  function openReceipt(receipt, fee, payment, popup) {
    popup = popup || window.open("", "_blank");
    if (!popup) {
      window.alert("Your browser blocked the receipt window. Allow pop-ups for this school portal, then select Print receipt again.");
      return;
    }
    popup.document.open();
    popup.document.write(receiptHtml(receipt, fee, fee.student, fee.term, payment));
    popup.document.close();
    popup.focus();
  }

  function mount() {
    var section = document.getElementById("panel-fees");
    if (!section || section.dataset.feesMounted === "true") return;
    section.dataset.feesMounted = "true";
    section.innerHTML = '<div class="panel__head"><div><span class="eyebrow">School accounts</span><h2 id="heading-fees">Fees, payments and receipts</h2><p>Raise a fee record, record a manual payment and print an official receipt. Payments update the student and parent portals automatically.</p></div></div><div data-fees-content><p class="muted">Loading fee records…</p></div>';

    loadData().then(function (data) {
      render(section, data);
    }).catch(function (error) {
      section.querySelector("[data-fees-content]").innerHTML =
        '<p class="notice notice--error" role="alert">' + esc(error.message || "Could not load fee records.") + '</p><button class="btn btn--outline-navy" type="button" data-fees-retry>Try again</button>';
    });

    section.addEventListener("click", function (event) {
      if (event.target.closest("[data-fees-retry]")) {
        section.dataset.feesMounted = "false";
        mount();
        return;
      }
      var printButton = event.target.closest("[data-print-receipt]");
      if (printButton) {
        var receiptPopup = window.open("", "_blank");
        var feeId = printButton.getAttribute("data-fee-id");
        var paymentId = printButton.getAttribute("data-payment-id");
        loadData().then(function (data) {
          var fee = data.fees.concat(data.archivedFees || []).find(function (item) { return item.id === feeId; });
          var payment = fee && fee.payments.find(function (item) { return item.id === paymentId; });
          if (fee && payment) openReceipt({ receipt_number: payment.reference }, fee, payment, receiptPopup);
        }).catch(function (error) { window.alert(error.message || "Could not load this receipt."); });
      }
    });

    section.addEventListener("submit", function (event) {
      var form = event.target;
      if (!form.matches("[data-create-fee], [data-record-payment]")) return;
      event.preventDefault();
      var c = client();
      if (!c) { window.alert("The school database is not connected."); return; }
      var button = form.querySelector('[type="submit"]');
      var message = form.querySelector("[data-form-message]");
      button.disabled = true;
      message.textContent = "Saving…";
      message.className = "muted";

      if (form.matches("[data-create-fee]")) {
        var fd = new FormData(form);
        var amount = Math.round(Number(fd.get("amount_naira")) * 100);
        if (!Number.isSafeInteger(amount) || amount <= 0) {
          message.textContent = "Enter a valid fee amount greater than zero.";
          message.className = "notice notice--error";
          button.disabled = false;
          return;
        }
        c.from("fee_records").insert({
          student_id: fd.get("student_id"),
          term_id: fd.get("term_id"),
          fee_type: String(fd.get("fee_type") || "").trim(),
          amount_due_kobo: amount,
          status: "unpaid"
        }).select("id").single().then(function (result) {
          if (result.error) throw new Error(result.error.message || "Could not create the fee record.");
          message.textContent = "Fee record created. You can now record a full or partial payment.";
          message.className = "notice notice--success";
          return loadData().then(function (fresh) { render(section, fresh); });
        }).catch(function (error) {
          message.textContent = error.message || "Could not create the fee record.";
          message.className = "notice notice--error";
          button.disabled = false;
        });
        return;
      }

      var paymentData = new FormData(form);
      var amountKobo = Math.round(Number(paymentData.get("amount_naira")) * 100);
      if (!Number.isSafeInteger(amountKobo) || amountKobo <= 0) {
        message.textContent = "Enter a valid payment amount greater than zero.";
        message.className = "notice notice--error";
        button.disabled = false;
        return;
      }
      var selectedFeeOption = form.elements.fee_record_id.options[form.elements.fee_record_id.selectedIndex];
      var selectedBalance = Number(selectedFeeOption && selectedFeeOption.getAttribute("data-balance-kobo") || 0);
      var selectedTotal = Number(selectedFeeOption && selectedFeeOption.getAttribute("data-total-kobo") || 0);
      var selectedPaid = Number(selectedFeeOption && selectedFeeOption.getAttribute("data-paid-kobo") || 0);
      if (!selectedFeeOption || !selectedFeeOption.value || amountKobo > selectedBalance) {
        message.textContent = "Choose a fee record and enter an amount no greater than its outstanding balance.";
        message.className = "notice notice--error";
        button.disabled = false;
        return;
      }
      var remainingAfterPayment = selectedBalance - amountKobo;
      var confirmed = window.confirm(
        "Please review before recording this payment:\\n\\n" +
        "Total fee: " + naira(selectedTotal) + "\\n" +
        "Previously paid: " + naira(selectedPaid) + "\\n" +
        "Amount paid today: " + naira(amountKobo) + "\\n" +
        "Remaining balance after payment: " + naira(remainingAfterPayment) +
        "\\n\\nRecord this payment and generate its receipt?"
      );
      if (!confirmed) {
        button.disabled = false;
        message.textContent = "Payment not recorded. You can review or change the amount.";
        message.className = "muted";
        return;
      }
      var receiptPopup = window.open("", "_blank");
      var paymentSaved = false;
      var savedReceiptNumber = "";
      var paidDate = String(paymentData.get("paid_at") || "");
      var paidAt = paidDate ? new Date(paidDate + "T12:00:00").toISOString() : new Date().toISOString();
      c.rpc("record_manual_payment", {
        p_fee_record_id: paymentData.get("fee_record_id"),
        p_amount_kobo: amountKobo,
        p_method: paymentData.get("method"),
        p_provider_reference: paymentData.get("provider_reference") || null,
        p_paid_at: paidAt
      }).then(function (result) {
        if (result.error) throw new Error(result.error.message || "Could not record this payment.");
        var receipt = result.data;
        paymentSaved = true;
        savedReceiptNumber = receipt.receipt_number || "";
        return loadData().then(function (fresh) {
          var fee = fresh.fees.find(function (item) { return item.id === receipt.fee_record_id; });
          var payment = fee && fee.payments.find(function (item) { return item.reference === receipt.receipt_number; });
          if (fee && payment) openReceipt(receipt, fee, payment, receiptPopup);
          else if (receiptPopup && !receiptPopup.closed) receiptPopup.close();
          render(section, fresh, "Payment recorded. Receipt " + receipt.receipt_number + " generated.");
        });
      }).catch(function (error) {
        if (paymentSaved) {
          if (receiptPopup && !receiptPopup.closed) receiptPopup.close();
          message.textContent = "Payment was saved successfully (receipt " + savedReceiptNumber + "), but the fee account could not refresh. Reload the page to confirm the balance and print the receipt from payment history.";
          message.className = "notice notice--success";
        } else {
          if (receiptPopup && !receiptPopup.closed) receiptPopup.close();
          message.textContent = error.message || "Could not record this payment.";
          message.className = "notice notice--error";
        }
        button.disabled = false;
      });
    });
  }

  function render(section, data, successMessage) {
    var students = data.students.filter(function (s) { return s.status === "active"; });
    var terms = data.terms || [];
    var currentTerm = terms.find(function (t) { return t.is_current; }) || terms[0];
    var openFees = data.fees.filter(function (f) { return f.computed_status !== "Paid" && f.computed_status !== "Waived"; });
    var totalDue = data.fees.reduce(function (sum, f) { return sum + Number(f.amount_due_kobo || 0); }, 0);
    var totalPaid = data.fees.reduce(function (sum, f) { return sum + f.paid_kobo; }, 0);
    var totalBalance = data.fees.reduce(function (sum, f) { return sum + f.balance_kobo; }, 0);
    var content = section.querySelector("[data-fees-content]");
    content.innerHTML =
      (successMessage ? '<p class="notice notice--success" role="status">' + esc(successMessage) + '</p>' : '') +
      '<div class="stat-grid mt-1"><div class="stat"><span class="stat__label">Total fees raised</span><span class="stat__value">' + esc(naira(totalDue)) + '</span></div><div class="stat"><span class="stat__label">Payments recorded</span><span class="stat__value">' + esc(naira(totalPaid)) + '</span></div><div class="stat stat--alert"><span class="stat__label">Outstanding balance</span><span class="stat__value">' + esc(naira(totalBalance)) + '</span></div></div>' +
      '<div class="fees-admin-grid mt-2"><section class="class-editor-section"><h3>Create fee record</h3><p class="muted">Add a fee against a student and academic term. No online payment is initiated.</p><form class="form-stack" data-create-fee><label>Student<select class="form-control" name="student_id" required><option value="">Choose student</option>' +
      students.map(function (s) { return '<option value="' + esc(s.id) + '">' + esc(fullName(s) + " · " + (s.admission_no || "No admission number")) + '</option>'; }).join("") +
      '</select></label><label>Academic term<select class="form-control" name="term_id" required><option value="">Choose term</option>' +
      terms.map(function (t) { var session = t.academic_sessions && t.academic_sessions.name ? " · " + t.academic_sessions.name : ""; return '<option value="' + esc(t.id) + '"' + (currentTerm && t.id === currentTerm.id ? " selected" : "") + '>' + esc(t.name + session) + '</option>'; }).join("") +
      '</select></label><label>Fee category<input class="form-control" name="fee_type" maxlength="80" placeholder="e.g. School fees, examination fee, uniform" required></label><label>Amount due (₦)<input class="form-control" type="number" name="amount_naira" min="0.01" step="0.01" required></label><p class="muted" data-form-message role="status"></p><button class="btn btn--primary" type="submit">Create fee record</button></form></section>' +
      '<section class="class-editor-section"><h3>Record manual payment</h3><p class="muted">Record cash, bank transfer or POS payments received by the school. Each saved payment receives its own receipt.</p><form class="form-stack" data-record-payment><label>Student fee record<select class="form-control" name="fee_record_id" required><option value="">Choose outstanding fee</option>' +
      openFees.map(function (f) { return '<option value="' + esc(f.id) + '" data-total-kobo="' + Number(f.amount_due_kobo || 0) + '" data-paid-kobo="' + Number(f.paid_kobo || 0) + '" data-balance-kobo="' + Number(f.balance_kobo || 0) + '">' + esc(fullName(f.student) + " · " + (f.student && f.student.admission_no || "—") + " · " + f.fee_type) + '</option>'; }).join("") +
      '</select></label><div class="form-grid"><label>Total fee amount (₦)<input class="form-control" type="text" data-total-fee readonly value="Select a fee record"></label><label>Previously paid (₦)<input class="form-control" type="text" data-previously-paid readonly value="—"></label></div><label>Amount paid today (₦)<input class="form-control" type="number" name="amount_naira" min="0.01" step="0.01" placeholder="Enter amount received today" required></label><div class="form-grid"><label>Remaining balance before payment (₦)<input class="form-control" type="text" data-balance-before readonly value="—"></label><label>Balance after this payment (₦)<input class="form-control" type="text" data-balance-after readonly value="—"></label></div><p class="muted" data-payment-preview role="status" aria-live="polite">Choose a student fee record and enter the amount received today to preview the updated balance.</p><div class="form-grid"><label>Payment method<select class="form-control" name="method" required><option value="cash">Cash</option><option value="transfer">Bank transfer</option><option value="pos">POS</option></select></label><label>Date received<input class="form-control" type="date" name="paid_at" max="' + new Date().toISOString().slice(0,10) + '" value="' + new Date().toISOString().slice(0,10) + '" required></label></div><label>Bank / transfer reference (optional)<input class="form-control" name="provider_reference" maxlength="120" placeholder="External transaction reference"></label><p class="muted" data-form-message role="status"></p><button class="btn btn--primary" type="submit"' + (openFees.length ? "" : " disabled") + '>Review and record payment</button></form></section></div>' +
      '<section class="class-editor-section mt-2"><h3>Student fee accounts</h3><p class="muted">Paid totals and balances are calculated from recorded payments. Select a receipt to print another copy.</p>' +
      (data.fees.length ? '<div class="table-wrap"><table class="table"><thead><tr><th>Student</th><th>Fee / term</th><th>Amount due</th><th>Paid</th><th>Balance</th><th>Status</th></tr></thead><tbody>' +
      data.fees.map(function (f) { return '<tr><th scope="row">' + esc(fullName(f.student)) + '<small>' + esc(f.student && f.student.admission_no || "—") + '</small></th><td>' + esc(f.fee_type + " · " + (f.term && f.term.name || "—")) + '</td><td>' + esc(naira(f.amount_due_kobo)) + '</td><td>' + esc(naira(f.paid_kobo)) + '</td><td>' + esc(naira(f.balance_kobo)) + '</td><td>' + esc(f.computed_status) + '</td></tr>'; }).join("") +
      '</tbody></table></div>' : '<p class="muted">No fee records have been created yet.</p>') + '</section>' +
      '<section class="class-editor-section mt-2"><h3>Payment and receipt history</h3>' +
       (data.fees.concat(data.archivedFees || []).some(function (f) {
          return f.payments.some(function (payment) { return payment.status === "recorded"; });
        }) ? '<div class="table-wrap"><table class="table"><thead><tr><th>Receipt number</th><th>Student</th><th>Amount</th><th>Method</th><th>Date</th><th>Record</th><th>Action</th></tr></thead><tbody>' +
       data.fees.concat(data.archivedFees || []).reduce(function (all, f) { return all.concat(f.payments.filter(function (p) { return p.status === "recorded"; }).map(function (p) { return { fee: f, payment: p }; })); }, []).map(function (item) { var p = item.payment, f = item.fee; return '<tr><th scope="row">' + esc(p.reference) + '</th><td>' + esc(fullName(f.student)) + '</td><td>' + esc(naira(p.amount_kobo)) + '</td><td>' + esc(p.method) + '</td><td>' + esc(dateLabel(p.paid_at)) + '</td><td>' + (f.archived_at ? "Archived fee" : "Active fee") + '</td><td><button class="btn btn--small btn--outline-navy" type="button" data-print-receipt data-fee-id="' + esc(f.id) + '" data-payment-id="' + esc(p.id) + '">Print receipt</button></td></tr>'; }).join("") +
      '</tbody></table></div>' : '<p class="muted">No payments have been recorded yet.</p>') + '</section>';

    var paymentForm = content.querySelector("[data-record-payment]");
    if (paymentForm) {
      var feeSelect = paymentForm.elements.fee_record_id;
      var amountInput = paymentForm.elements.amount_naira;
      var totalInput = paymentForm.querySelector("[data-total-fee]");
      var paidInput = paymentForm.querySelector("[data-previously-paid]");
      var beforeInput = paymentForm.querySelector("[data-balance-before]");
      var afterInput = paymentForm.querySelector("[data-balance-after]");
      var preview = paymentForm.querySelector("[data-payment-preview]");
      function updatePaymentPreview() {
        var option = feeSelect.options[feeSelect.selectedIndex];
        var hasFee = option && option.value;
        var total = hasFee ? Number(option.getAttribute("data-total-kobo") || 0) : 0;
        var paid = hasFee ? Number(option.getAttribute("data-paid-kobo") || 0) : 0;
        var balance = hasFee ? Number(option.getAttribute("data-balance-kobo") || 0) : 0;
        var today = Math.round(Number(amountInput.value || 0) * 100);
        totalInput.value = hasFee ? naira(total) : "Select a fee record";
        paidInput.value = hasFee ? naira(paid) : "—";
        beforeInput.value = hasFee ? naira(balance) : "—";
        amountInput.max = hasFee ? (balance / 100).toFixed(2) : "";
        if (!hasFee || !amountInput.value || !Number.isSafeInteger(today) || today <= 0) {
          afterInput.value = "—";
          preview.textContent = hasFee ? "Enter the amount received today to preview the new balance." : "Choose a student fee record and enter the amount received today to preview the updated balance.";
          preview.className = "muted";
          return;
        }
        if (today > balance) {
          afterInput.value = "Amount exceeds balance";
          preview.textContent = "The amount entered is greater than the outstanding balance. Reduce it before recording this payment.";
          preview.className = "notice notice--error";
          return;
        }
        afterInput.value = naira(balance - today);
        preview.textContent = "After receiving " + naira(today) + " today, the student's remaining balance will be " + naira(balance - today) + ". Review these figures before recording the payment.";
        preview.className = "notice notice--success";
      }
      feeSelect.addEventListener("change", updatePaymentPreview);
      amountInput.addEventListener("input", updatePaymentPreview);
      updatePaymentPreview();
    }
  }

  function install() {
    var dashboard = window.PortalDashboard;
    if (dashboard && !dashboard.__feesInstalled) {
      dashboard.__feesInstalled = true;
      var original = dashboard.renderPanels;
      dashboard.renderPanels = function () {
        original.apply(this, arguments);
        if (this.role === "admin") mount();
      };
    }

    // Also observe the dashboard container. This covers cases where the
    // portal renderer creates/replaces its panels after this script runs.
    var container = document.querySelector("[data-dash-panels]");
    if (container && window.MutationObserver && !container.__feesObserver) {
      var observer = new MutationObserver(function () {
        var shell = document.querySelector("[data-portal-dashboard]");
        var feePanel = document.getElementById("panel-fees");
        if (shell && shell.getAttribute("data-portal-dashboard") === "admin" && feePanel) {
          mount();
        }
      });
      observer.observe(container, { childList: true, subtree: true });
      container.__feesObserver = observer;
    }

    // Retry once the document is ready in case the dashboard shell was not
    // present when this file was evaluated.
    var shell = document.querySelector("[data-portal-dashboard]");
    if (shell && shell.getAttribute("data-portal-dashboard") === "admin" &&
        document.getElementById("panel-fees")) {
      mount();
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", install, { once: true });
  } else {
    install();
  }

  // Public mount hook used by PortalDashboard after it has rendered panels.
  window.DarelFeesAdmin = { mount: mount };
})();