/* DAREL HIKMAH INTERNATIONAL ACADEMY
   Portal data adapter — LIVE BACKEND (no demo data).

   Each public method returns a Promise resolving to { data, error }, the same
   shape a Supabase call uses, so the renderer in js/portal.js only cares about
   the returned config object.

   Security: every read passes through the shared anon-key client
   (`SupabaseClient.getClient()`). Row-Level Security on the server decides what
   this browser may see. The service-role key is never present in the browser;
   admissions submission goes through the admissions Edge Function instead.

   The config object shape the renderer consumes:
     {
       role, roleLabel,
       person: { name, meta },
       stats:   [ { label, value, hint, tone? } ],
       panels:  [ { id, title, intro, kind, caption, columns, rows, records,
                    emptyMessage, note?, subjects?, gradeKey?, lessons?, ... } ]
     }
*/

(function () {
  "use strict";

  function c() {
    return (typeof SupabaseClient !== "undefined" && SupabaseClient.isConfigured())
      ? SupabaseClient.getClient()
      : null;
  }

  function nc() {
    return { data: null, error: { message: "Supabase is not configured on this page." } };
  }

  var CBT_API_URL = "https://gyrucocuozyhlnzgkzvd.supabase.co/functions/v1/cbt-api";
  var CBT_API_KEY = "sb_publishable_tIWx7KNFDaAUEw2xQnJ3cQ_zwTPQ4eT";

  function invokeCbt(action, payload) {
    var client = c();
    if (!client) return Promise.reject(new Error("The school sign-in service is unavailable."));
    return client.auth.getSession().then(function (sessionResponse) {
      var session = sessionResponse.data && sessionResponse.data.session;
      if (!session || !session.access_token) throw new Error("Your school session has expired. Sign in again.");
      return fetch(CBT_API_URL, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + session.access_token,
          apikey: CBT_API_KEY,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(Object.assign({ action: action }, payload || {}))
      }).then(function (response) {
        return response.json().then(function (result) {
          if (!response.ok) throw new Error(result.error || "The CBT service could not complete this request.");
          return result.data;
        });
      });
    });
  }

  function currentProfile() {
    var client = c();
    if (!client) { return Promise.reject(nc()); }
    return client.auth.getUser()
      .then(function (res) {
        var user = res && res.data && res.data.user;
        if (!user || !user.id) { return { data: null, error: { code: "no-session" } }; }
        return client.from("profiles")
          .select("id,email,full_name,role,is_active,created_at,updated_at")
          .eq("id", user.id)
          .maybeSingle();
      });
  }

  function fmtDate(d) {
    if (!d) { return ""; }
    try { return new Date(d).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }); }
    catch (e) { return ""; }
  }

  function feePaid(fee) {
    return (fee.payments || []).filter(function (payment) { return payment.status === "recorded"; })
      .reduce(function (sum, payment) { return sum + Number(payment.amount_kobo || 0); }, 0);
  }

  function feeBalance(fee) {
    return Math.max(0, Number(fee.amount_due_kobo || 0) - feePaid(fee));
  }

  function feeStatus(fee) {
    if (fee.status === "waived") return "WAIVED";
    var paid = feePaid(fee);
    if (paid >= Number(fee.amount_due_kobo || 0)) return "PAID";
    return paid > 0 ? "PARTIALLY PAID" : "UNPAID";
  }

  function money(n) {
    if (n == null || n === "") { return ""; }
    try { return new Intl.NumberFormat(undefined, { style: "currency", currency: "NGN" }).format(Number(n)); }
    catch (e) { return String(n); }
  }

  function toneForStatus(status) {
    var map = {
      present: "ok", Published: "ok", Delivered: "ok", Submitted: "ok",
      enrolled: "ok", paid: "ok", "28 of 28 returned": "ok", "Returned": "ok",
      "Part paid": "due", "Awaiting documents": "due", "Under review": "due",
      "Awaiting interview": "due", late: "due", pending: "due", draft: "muted",
      "Not started": "due", "On request": "alert", outstanding: "late",
      absent: "late", overdue: "late"
    };
    return map[String(status)] || "muted";
  }

  /* Current term row (is_current = true). */
  function currentTerm(client) {
return client.from("terms").select("id,name,session_id").eq("is_current", true).maybeSingle();
  }
  /* Resolve the logged-in student row via the profile id. */
  function resolveStudent(client, profileId) {
  return client.from("students")
    .select("id,profile_id,admission_no,first_name,middle_name,last_name,date_of_birth,gender,status")
    .eq("profile_id", profileId)
    .is("deleted_at", null)
    .maybeSingle()
    .then(function (res) {
      if (res.error || !res.data) return res;

      var student = res.data;
      student.admission_number = student.admission_no;
      student.full_name = [student.first_name, student.last_name]
        .filter(Boolean)
        .join(" ");

      return { data: student, error: null };
    });
}

  /* Resolve the logged-in staff row. */
  function resolveStaff(client, profileId) {
  return client.from("staff")
    .select("id,profile_id,staff_no,full_name,job_title,status,created_at")
    .eq("profile_id", profileId)
    .maybeSingle();
}
  /* Resolve the logged-in parent row + their children. */
  function resolveParent(client, profileId) {
    return client.from("parents")
      .select("id,profile_id,full_name,phone,relationship_note,status,created_at")
      .eq("profile_id", profileId)
      .maybeSingle();
  }

  function parentChildren(client, parentId) {
    return client.from("parent_students")
      .select("id,relationship,student:students!inner(id,admission_no,first_name,middle_name,last_name,gender,status,deleted_at)")
      .eq("parent_id", parentId);
  }

  /* ---- Dashboard builders ---- */

  var PortalData = window.PortalData = {};
  PortalData.isDemo = false;

  PortalData.getSession = function () {
    var client = c();
    if (!client) { return Promise.resolve({ data: { session: null, user: null }, error: null }); }
    return client.auth.getSession().then(function (res) {
      var session = res && res.data && res.data.session;
      if (!session) { return { data: { session: null, user: null }, error: null }; }
      return client.auth.getUser().then(function (u) {
        return { data: { session: session, user: (u && u.data && u.data.user) || null }, error: null };
      });
    });
  };

  PortalData.getMeta = function () {
    var client = c();
    if (!client) { return Promise.resolve(nc()); }
    return Promise.all([
      client.from("academic_sessions").select("name").eq("is_current", true).maybeSingle(),
      client.from("terms").select("name").eq("is_current", true).maybeSingle()
    ]).then(function (r) {
      var session = (r[0].data && r[0].data.name) || "Not set";
      var term = (r[1].data && r[1].data.name) || "Not set";
      return { data: { school: "Darel Hikmah International Academy", session: session, term: term, today: new Date() }, error: null };
    }, function () { return Promise.resolve(nc()); });
  };

  /* ------------------------------------------------------------------ STUDENT */
  
  PortalData.getStudentDashboard = function () {
    var client = c();
    if (!client) return Promise.resolve(nc());

    return currentProfile().then(function (profRes) {
      if (profRes.error || !profRes.data) {
        return { data: null, error: profRes.error || { message: "Your profile could not be found." } };
      }

      return resolveStudent(client, profRes.data.id).then(function (stRes) {
        if (stRes.error) return { data: null, error: stRes.error };
        if (!stRes.data) {
          return { data: null, error: { message: "Your login is active, but your student record has not been created by the school yet." } };
        }

        var student = stRes.data;
        var fullName = student.full_name || [student.first_name, student.middle_name, student.last_name].filter(Boolean).join(" ") || "Student";
        return currentTerm(client).then(function (termRes) {
          if (termRes.error) return { data: null, error: termRes.error };
          var term = termRes.data;
          var enrolQuery = client.from("enrolments")
            .select("id,class_id,student_id,session_id,status,classes(id,name,level,arm),academic_sessions(name)")
            .eq("student_id", student.id)
            .eq("status", "active");
          if (term && term.session_id) enrolQuery = enrolQuery.eq("session_id", term.session_id);

          return enrolQuery.then(function (enrolRes) {
            if (enrolRes.error) return { data: null, error: enrolRes.error };
            var enrolments = enrolRes.data || [];
            var enrolmentIds = enrolments.map(function (e) { return e.id; });
            var classIds = enrolments.map(function (e) { return e.class_id; }).filter(Boolean);
            var classInfo = enrolments.length ? enrolments[0].classes : null;

            var requests = [
              enrolmentIds.length
                ? client.from("attendance").select("attendance_date,status,note,enrolment_id").in("enrolment_id", enrolmentIds).order("attendance_date", { ascending: false })
                : Promise.resolve({ data: [], error: null }),
              client.from("fee_records").select("id,fee_type,amount_due_kobo,status,due_date,term_id,payments(id,amount_kobo,method,reference,paid_at,status,provider_reference)").eq("student_id", student.id).is("archived_at", null),
              enrolmentIds.length
                ? client.from("results").select("id,enrolment_id,subject_id,ca_score,exam_score,total,grade,status,published_at,subject:subjects(name)").in("enrolment_id", enrolmentIds).eq("status", "published")
                : Promise.resolve({ data: [], error: null }),
              classIds.length
                ? client.from("assignments").select("id,title,description,due_date,class_id,subject:subjects(name)").in("class_id", classIds).order("due_date", { ascending: true })
                : Promise.resolve({ data: [], error: null }),
              classIds.length
                ? client.from("learning_materials").select("id,title,created_at,class_id,subject:subjects(name)").in("class_id", classIds).eq("status", "published").order("created_at", { ascending: false })
                : Promise.resolve({ data: [], error: null }),
              client.from("announcements").select("id,title,body,created_at,audience,class_id,publish_at,expires_at,status").eq("status", "published").or("publish_at.is.null,publish_at.lte." + new Date().toISOString()).or("expires_at.is.null,expires_at.gt." + new Date().toISOString()).order("created_at", { ascending: false }),
              client.from("academic_sessions").select("name").eq("is_current", true).maybeSingle(),
              classIds.length && term && term.session_id
                ? client.from("teaching_assignments")
                    .select("is_class_teacher,staff:staff!inner(full_name,job_title),subject:subjects(name)")
                    .in("class_id", classIds).eq("session_id", term.session_id)
                : Promise.resolve({ data: [], error: null }),
              invokeCbt("student.released_results").then(function (value) {
                return { data: value.results || [], error: null };
              }).catch(function () { return { data: [], error: null, warning: true }; })
            ];

            return Promise.all(requests).then(function (r) {
              var failed = r.find(function (item) { return item && item.error; });
              if (failed) return { data: null, error: { message: failed.error.message || "Could not load student dashboard information." } };

              var attendance = r[0].data || [];
              var fees = r[1].data || [];
              var results = r[2].data || [];
              var assignments = r[3].data || [];
              var materials = r[4].data || [];
              var announcements = (r[5].data || []).filter(function (a) {
                return a.audience === "all" || a.audience === "students" ||
                  (a.audience === "class" && classIds.indexOf(a.class_id) !== -1);
              });
              var session = r[6].data;
              var teacherAssignments = r[7].data || [];
              var cbtResults = r[8].data || [];
              var cbtResultsUnavailable = !!r[8].warning;
              var teacherRecords = teacherAssignments.map(function (item) {
                var teacherName = item.staff && item.staff.full_name ? item.staff.full_name : "Teacher";
                var subjectName = item.subject && item.subject.name ? item.subject.name : "Subject";
                return {
                  title: item.is_class_teacher ? "Class teacher" : subjectName,
                  meta: teacherName,
                  badge: item.is_class_teacher ? "Class teacher" : "Subject teacher",
                  body: item.staff && item.staff.job_title ? item.staff.job_title : ""
                };
              }).filter(function (item, index, all) {
                return all.findIndex(function (candidate) {
                  return candidate.title === item.title && candidate.meta === item.meta;
                }) === index;
              });
              var present = attendance.filter(function (a) { return a.status === "present"; }).length;
              var pct = attendance.length ? Math.round(present / attendance.length * 100) + "%" : "—";
              var feeOutstanding = fees.filter(function (f) { return f.status !== "waived"; })
                .reduce(function (sum, f) { return sum + feeBalance(f) / 100; }, 0);
              var classLabel = classInfo ? classInfo.name + (classInfo.level ? " (" + classInfo.level + ")" : "") : "Not yet allocated";
              var resultRecords = results.map(function (result) {
                return {
                  title: result.subject && result.subject.name ? result.subject.name : "Subject result",
                  meta: "Score: " + (result.total == null ? "Not recorded" : result.total) + (result.grade ? " · Grade " + result.grade : ""),
                  badge: "Published",
                  body: result.published_at ? "Published " + fmtDate(result.published_at) : "Published result"
                };
              }).concat(cbtResults.map(function (result) {
                return {
                  title: result.exam_title,
                  meta: result.subject_name + " · Score: " + result.score + " / " + result.max_score,
                  badge: "CBT result released",
                  body: result.session_name + " · Published " + fmtDate(result.released_at)
                };
              }));
              if (cbtResultsUnavailable) {
                resultRecords.push({
                  title: "CBT results are temporarily unavailable",
                  meta: "Online assessment service",
                  badge: "Service notice",
                  body: "Your other school records are still available. The assessment service could not be reached, so released CBT results may not appear yet. Please try again later or contact the school office."
                });
              }
              var workRecords = assignments.map(function (a) {
                return { title: a.title, meta: (a.subject && a.subject.name ? a.subject.name + " · " : "") + (a.due_date ? "Due " + fmtDate(a.due_date) : "No due date"), badge: "Assignment", body: a.description || "" };
              }).concat(materials.map(function (m) {
                return { title: m.title, meta: (m.subject && m.subject.name ? m.subject.name + " · " : "") + "Learning material", badge: "Material", body: "" };
              }));

              return {
                data: {
                  role: "student",
                  roleLabel: "Student Portal",
                  person: { name: fullName, meta: "Student no. " + (student.admission_number || "Not assigned") + " · " + classLabel },
                  stats: [
                    { label: "Attendance", value: pct, hint: present + " of " + attendance.length + " entries marked", tone: "ok" },
                    { label: "Subjects", value: String(new Set(results.map(function (result) { return result.subject_id; }).concat(assignments.map(function (assignment) { return assignment.subject_id; })).filter(Boolean)).size), hint: "Subjects with records" },
                    { label: "Assignments", value: String(assignments.length), hint: "For your class" },
                    { label: "Fees outstanding", value: money(feeOutstanding), hint: fees.length + " fee records", tone: "alert" }
                  ],
                  panels: [
                    {
                      id: "record", title: "My student record",
                      intro: "Your student details recorded by the school.",
                      kind: "table", caption: "Student information",
                      columns: ["Item", "Detail"],
                      rows: [
                        ["Name", fullName],
                        ["Student number", student.admission_number || "Not assigned"],
                        ["Class", classLabel],
                        ["Academic session", (session && session.name) || "Not set"],
                        ["Gender", student.gender || "Not recorded"],
                        ["Status", student.status || "Not recorded"]
                      ],
                      emptyMessage: "No student information is available."
                    },
                    {
                      id: "teachers", title: "My teachers",
                      intro: "The class teacher and subject teachers assigned to your class.",
                      kind: "records", records: teacherRecords,
                      emptyMessage: "Your teachers have not been assigned yet. Please check with the school office."
                    },
                    {
                      id: "attendance", title: "My attendance",
                      intro: "Attendance recorded for your enrolments.",
                      kind: "table", caption: "Attendance history",
                      columns: ["Date", "Status", "Remark"],
                      rows: attendance.map(function (a) { return [fmtDate(a.attendance_date), a.status || "—", a.note || ""]; }),
                      emptyMessage: "No attendance has been recorded yet."
                    },
                    {
                      id: "results", title: "Results and report card",
                      intro: "Only results published by the school are shown here.",
                      kind: "records", records: resultRecords,
                      emptyMessage: "No published results are available yet."
                    },
                    {
                      id: "assignments", title: "Assignments and learning materials",
                      intro: "Work and resources shared for your class.",
                      kind: "records", records: workRecords,
                      emptyMessage: "No assignments or published learning materials are available yet."
                    },
                    {
                      id: "announcements", title: "School announcements",
                      intro: "Published school-wide and relevant class notices.",
                      kind: "records",
                      records: announcements.map(function (a) { return { title: a.title, meta: "Posted " + fmtDate(a.created_at), badge: null, body: a.body || "" }; }),
                      emptyMessage: "There are no announcements at the moment."
                    },
                    {
                      id: "fees", title: "Fees and payment status",
                      intro: "View each school fee, the total paid so far, your remaining balance and every recorded payment.",
                      kind: "fees",
                      feeRecords: fees.map(function (fee) {
                        return {
                          id: fee.id, description: fee.fee_type || "School fee",
                          totalKobo: Number(fee.amount_due_kobo || 0),
                          paidKobo: feePaid(fee), balanceKobo: feeBalance(fee),
                          dueDate: fee.due_date ? fmtDate(fee.due_date) : "—",
                          status: feeStatus(fee),
                          payments: (fee.payments || []).filter(function (p) { return p.status === "recorded"; })
                            .sort(function (a, b) { return new Date(b.paid_at || 0) - new Date(a.paid_at || 0); })
                            .map(function (p) { return { receipt: p.reference, amountKobo: Number(p.amount_kobo || 0), date: fmtDate(p.paid_at), method: p.method || "—" }; })
                        };
                      }),
                      emptyMessage: "No fee records are available yet."
                    }
                  ],
                  metaTerm: term ? term.name : "",
                  metaSession: (session && session.name) || ""
                },
                error: null
              };
            });
          });
        });
      });
    }).catch(function (err) {
      return { data: null, error: { message: err && err.message ? err.message : "Could not load the student dashboard." } };
    });
  };

  /* ------------------------------------------------------------------ PARENT */
  PortalData.getParentDashboard = function () {
    var client = c();
    if (!client) return Promise.resolve(nc());

    return currentProfile().then(function (profRes) {
      if (profRes.error || !profRes.data) {
        return { data: null, error: profRes.error || { message: "Your profile could not be found." } };
      }

      return resolveParent(client, profRes.data.id).then(function (parRes) {
        if (parRes.error) return { data: null, error: parRes.error };
        if (!parRes.data) {
          return { data: null, error: { message: "Your login is active, but the school has not created your parent record yet." } };
        }

        var parent = parRes.data;
        return parentChildren(client, parent.id).then(function (linkRes) {
          if (linkRes.error) return { data: null, error: linkRes.error };

          var children = (linkRes.data || []).map(function (link) {
            var student = link.student;
            if (!student || student.deleted_at) return null;
            student.full_name = [student.first_name, student.middle_name, student.last_name].filter(Boolean).join(" ");
            student.admission_number = student.admission_no;
            return student;
          }).filter(Boolean);

          if (!children.length) {
            return {
              data: {
                role: "parent",
                roleLabel: "Parent Portal",
                person: { name: parent.full_name || "Parent", meta: "No children linked yet" },
                stats: [],
                panels: [{
                  id: "children",
                  title: "Linked children",
                  intro: "The school will show your child's information after administration links the student record to your account.",
                  kind: "records",
                  records: [],
                  emptyMessage: "No children have been linked to this parent account yet. Please contact the school office."
                }],
                metaTerm: "",
                metaSession: ""
              },
              error: null
            };
          }

          // Keep the current single-child dashboard scope, but use real database columns.
          var child = children[0];
          return currentTerm(client).then(function (termRes) {
            if (termRes.error) return { data: null, error: termRes.error };
            var term = termRes.data;
            var enrolmentQuery = client.from("enrolments")
              .select("id,class_id,student_id,session_id,status,classes(id,name,level,arm),academic_sessions(name)")
              .eq("student_id", child.id)
              .eq("status", "active");
            if (term && term.session_id) enrolmentQuery = enrolmentQuery.eq("session_id", term.session_id);

            return enrolmentQuery.then(function (enrolRes) {
              if (enrolRes.error) return { data: null, error: enrolRes.error };
              var enrolments = enrolRes.data || [];
              var enrolmentIds = enrolments.map(function (e) { return e.id; });
              var classIds = enrolments.map(function (e) { return e.class_id; }).filter(Boolean);
              var classInfo = enrolments.length ? (enrolments[0].classes || null) : null;

              var requests = [
                enrolmentIds.length
                  ? client.from("attendance").select("attendance_date,status,note,enrolment_id").in("enrolment_id", enrolmentIds).order("attendance_date", { ascending: false })
                  : Promise.resolve({ data: [], error: null }),
                client.from("fee_records").select("id,fee_type,amount_due_kobo,status,due_date,term_id,payments(id,amount_kobo,method,reference,paid_at,status,provider_reference)").eq("student_id", child.id).is("archived_at", null),
                client.from("announcements").select("id,title,body,created_at,audience,class_id,publish_at,expires_at,status").eq("status", "published").or("publish_at.is.null,publish_at.lte." + new Date().toISOString()).or("expires_at.is.null,expires_at.gt." + new Date().toISOString()).order("created_at", { ascending: false }),
                enrolmentIds.length
                  ? client.from("results").select("id,enrolment_id,subject_id,ca_score,exam_score,total,grade,status,published_at,subject:subjects(name)").in("enrolment_id", enrolmentIds).eq("status", "published")
                  : Promise.resolve({ data: [], error: null }),
                classIds.length
                  ? client.from("assignments").select("id,title,description,due_date,class_id,subject:subjects(name)").in("class_id", classIds).order("due_date", { ascending: true })
                  : Promise.resolve({ data: [], error: null }),
                classIds.length
                  ? client.from("learning_materials").select("id,title,created_at,class_id,subject:subjects(name)").in("class_id", classIds).eq("status", "published").order("created_at", { ascending: false })
                  : Promise.resolve({ data: [], error: null }),
                client.from("academic_sessions").select("name").eq("is_current", true).maybeSingle(),
                invokeCbt("parent.released_results").then(function (value) {
                  return { data: value.results || [], error: null };
                }).catch(function () { return { data: [], error: null }; })
              ];

              return Promise.all(requests).then(function (r) {
                var failed = r.find(function (item) { return item && item.error; });
                if (failed) return { data: null, error: { message: failed.error.message || "Could not load parent dashboard information." } };

                var attendance = r[0].data || [];
                var fees = r[1].data || [];
                var announcements = (r[2].data || []).filter(function (a) {
                  return a.audience === "all" || a.audience === "parents" ||
                    (a.audience === "class" && classIds.indexOf(a.class_id) !== -1);
                });
                var results = r[3].data || [];
                var assignments = r[4].data || [];
                var materials = r[5].data || [];
                var session = r[6].data;
                var cbtResults = r[7].data || [];
                var cbtResultsUnavailable = !!r[7].warning;
                var present = attendance.filter(function (a) { return a.status === "present"; }).length;
                var attendancePct = attendance.length ? Math.round(present / attendance.length * 100) + "%" : "—";
                var totalFees = fees.reduce(function (sum, fee) { return sum + Number(fee.amount_due_kobo || 0) / 100; }, 0);
                var childClass = classInfo ? classInfo.name + (classInfo.level ? " (" + classInfo.level + ")" : "") : "Not yet allocated";
                var resultRows = results.map(function (result) {
                  return {
                    title: result.subject && result.subject.name ? result.subject.name : "Subject result",
                    meta: "Score: " + (result.total == null ? "Not recorded" : result.total) + (result.grade ? " · Grade " + result.grade : ""),
                    badge: "Published",
                    body: result.published_at ? "Published " + fmtDate(result.published_at) : "Published result"
                  };
                }).concat(cbtResults.map(function (result) {
                  return {
                    title: result.student_name + " · " + result.exam_title,
                    meta: result.subject_name + " · Score: " + result.score + " / " + result.max_score,
                    badge: "CBT result released",
                    body: result.session_name + " · Published " + fmtDate(result.released_at)
                  };
                }));
                if (cbtResultsUnavailable) {
                  resultRows.push({
                    title: "CBT results are temporarily unavailable",
                    meta: "Online assessment service",
                    badge: "Service notice",
                    body: "Your child's other school records are still available. The assessment service could not be reached, so released CBT results may not appear yet. Please try again later or contact the school office."
                  });
                }
                var workRecords = assignments.map(function (a) {
                  return { title: a.title, meta: (a.subject && a.subject.name ? a.subject.name + " · " : "") + (a.due_date ? "Due " + fmtDate(a.due_date) : "No due date"), badge: "Assignment", body: a.description || "" };
                }).concat(materials.map(function (m) {
                  return { title: m.title, meta: (m.subject && m.subject.name ? m.subject.name + " · " : "") + "Learning material", badge: "Material", body: "" };
                }));

                var panels = [
                  {
                    id: "record", title: "Pupil record",
                    intro: "The student details recorded by the school.",
                    kind: "table", caption: child.full_name + " — " + childClass,
                    columns: ["Item", "Detail"],
                    rows: [
                      ["Pupil", child.full_name || "Student"],
                      ["Student number", child.admission_number || "—"],
                      ["Class", childClass],
                      ["Academic session", (session && session.name) || "Not set"],
                      ["Relationship", (parent.relationship_note || "Parent/guardian")]
                    ],
                    emptyMessage: "No pupil record is available yet."
                  },
                  {
                    id: "attendance", title: "Attendance records",
                    intro: "Attendance entries for your linked child.",
                    kind: "table", caption: "Attendance for " + (child.full_name || "your child"),
                    columns: ["Date", "Status", "Remark"],
                    rows: attendance.map(function (a) { return [fmtDate(a.attendance_date), a.status || "—", a.note || ""]; }),
                    emptyMessage: "No attendance has been recorded yet."
                  },
                  {
                    id: "results", title: "Results and report card",
                    intro: "Only results published by the school are shown here.",
                    kind: "records", records: resultRows,
                    emptyMessage: "No published results are available yet."
                  },
                  {
                    id: "assignments", title: "Assignments and learning materials",
                    intro: "Classwork and learning resources shared for your child's class.",
                    kind: "records", records: workRecords,
                    emptyMessage: "No assignments or published learning materials are available yet."
                  },
                  {
                    id: "announcements", title: "Announcements and messages",
                    intro: "Published school-wide, parent, and relevant class notices.",
                    kind: "records",
                    records: announcements.map(function (a) { return { title: a.title, meta: "Posted " + fmtDate(a.created_at), badge: null, body: a.body || "" }; }),
                    emptyMessage: "There are no announcements at the moment."
                  },
                  {
                    id: "fees", title: "Fees and payment status",
                    intro: "Track fees, payments and the remaining balance for " + (child.full_name || "your child") + ".",
                    kind: "fees",
                    feeRecords: fees.map(function (fee) {
                      return {
                        id: fee.id, description: fee.fee_type || "School fee",
                        totalKobo: Number(fee.amount_due_kobo || 0),
                        paidKobo: feePaid(fee), balanceKobo: feeBalance(fee),
                        dueDate: fee.due_date ? fmtDate(fee.due_date) : "—",
                        status: feeStatus(fee),
                        payments: (fee.payments || []).filter(function (p) { return p.status === "recorded"; })
                          .sort(function (a, b) { return new Date(b.paid_at || 0) - new Date(a.paid_at || 0); })
                          .map(function (p) { return { receipt: p.reference, amountKobo: Number(p.amount_kobo || 0), date: fmtDate(p.paid_at), method: p.method || "—" }; })
                      };
                    }),
                    emptyMessage: "No fee records are available yet."
                  }
                ];

                return {
                  data: {
                    role: "parent", roleLabel: "Parent Portal",
                    person: { name: parent.full_name || "Parent", meta: (child.full_name || "Child") + " · Student no. " + (child.admission_number || "Not assigned") },
                    stats: [
                      { label: "Attendance", value: attendancePct, hint: present + " of " + attendance.length + " entries marked", tone: "ok" },
                      { label: "Days absent", value: String(attendance.filter(function (a) { return a.status === "absent"; }).length), hint: "Recorded absences" },
                      { label: "Assignments", value: String(assignments.length), hint: "For linked child's class" },
                      { label: "Fees due", value: money(fees.filter(function (fee) { return fee.status !== "waived"; }).reduce(function (sum, fee) { return sum + feeBalance(fee) / 100; }, 0)), hint: fees.length + " fee records", tone: "alert" }
                    ],
                    panels: panels,
                    metaTerm: term ? term.name : "",
                    metaSession: (session && session.name) || ""
                  },
                  error: null
                };
              });
            });
          });
        });
      });
    }).catch(function (err) {
      return { data: null, error: { message: err && err.message ? err.message : "Could not load the parent dashboard." } };
    });
  };

  /* -------------------------------------------------------------------- STAFF */
  
  /* -------------------------------------------------------------------- STAFF */
  PortalData.getStaffDashboard = function () {
    var client = c();

    if (!client) {
      return Promise.resolve(nc());
    }

    return currentProfile().then(function (profRes) {
      if (!profRes.data) {
        return {
          data: null,
          error: profRes.error || { code: "no-profile" }
        };
      }

      var profileId = profRes.data.id;

      return resolveStaff(client, profileId).then(function (stRes) {
        if (!stRes.data) {
          return {
            data: null,
            error: { code: "no-staff-record" }
          };
        }

        var staff = stRes.data;

        return Promise.all([
          client.from("teaching_assignments")
            .select("session_id,is_class_teacher,classes!inner(id,name,level,arm),subjects!inner(name)")
            .eq("staff_id", staff.id),

          client.from("assignments")
            .select("id,subject:subjects!inner(name),class:classes!inner(name),title,description,due_date,created_at")
            .eq("created_by", staff.id)
            .order("due_date", { ascending: false }),

          client.from("learning_materials")
            .select("id,subject:subjects!inner(name),title,storage_path,created_at")
            .eq("uploaded_by", staff.id)
            .order("created_at", { ascending: false }),

          client.from("announcements")
            .select("id,title,body,created_at,audience,status")
            .eq("created_by", profileId)
            .order("created_at", { ascending: false }),

          client.from("subjects")
            .select("name")
            .order("name"),

          currentTerm(client)
        ]).then(async function (r) {
          var failedQuery = r.find(function (item) {
            return item && item.error;
          });

          if (failedQuery) {
            return {
              data: null,
              error: {
                message: failedQuery.error.message ||
                  "Could not load staff dashboard data."
              }
            };
          }

          var allTaught = r[0].data || [];
          var assignments = r[1].data || [];
          var materials = r[2].data || [];
          var announcements = r[3].data || [];
          var allSubjects = r[4].data || [];
          var term = r[5].data;
          var taught = term && term.session_id
            ? allTaught.filter(function (item) { return item.session_id === term.session_id; })
            : [];

          var classIds = [];
          var classOptions = [];

          taught.forEach(function (item) {
            if (item.classes && !classIds.includes(item.classes.id)) {
              classIds.push(item.classes.id);
              classOptions.push(Object.assign({}, item.classes, { level: item.classes.level === "Basic" ? "Primary" : item.classes.level }));
            }
          });

          var rosterRes = classIds.length && term && term.session_id
            ? await client.from("enrolments")
                .select("student_id,class_id,students!inner(id,admission_no,first_name,middle_name,last_name,status,deleted_at),classes!inner(name,level,arm)")
                .in("class_id", classIds).eq("session_id", term.session_id).eq("status", "active")
            : { data: [], error: null };
          if (rosterRes.error) {
            return { data: null, error: { message: rosterRes.error.message || "Could not load your assigned class lists." } };
          }
          var rosterRows = (rosterRes.data || []).filter(function (item) {
            return item.students && item.students.status === "active" && !item.students.deleted_at;
          }).map(function (item) {
            var student = item.students;
            var classInfo = item.classes;
            return [
              student.admission_no || "—",
              [student.first_name, student.middle_name, student.last_name].filter(Boolean).join(" "),
              classInfo ? classInfo.name + (classInfo.level ? " · " + (classInfo.level === "Basic" ? "Primary" : classInfo.level) : "") : "—",
              "Active"
            ];
          });

          var now = new Date().toISOString();

          var due = assignments.filter(function (item) {
            return item.due_date && item.due_date >= now;
          });

          var panels = [];

          panels.push({
            id: "attendance",
            title: "Take the register",
            intro: "Mark attendance for a lesson.",
            kind: "register",
            caption: "Class register",
            classes: classOptions,
            subjects: allSubjects.map(function (subject) {
              return subject.name;
            }),
            lessons: [
              {
                ref: "default",
                time: "",
                subject: "Select",
                room: ""
              }
            ],
            records: [],
            emptyMessage: "There are no lessons waiting to be marked."
          });

          panels.push({
            id: "enrol-students",
            title: "Enrol a student",
            intro: "Create a student account and enrol them in one of your assigned classes. Their student number and initial password are generated automatically.",
            kind: "enrolment",
            classes: classOptions,
            emptyMessage: "You need an active class assignment before enrolling students."
          });

          panels.push({
            id: "class",
            title: "My class list",
            intro: "Pupils in the classes you teach.",
            kind: "table",
            caption: "Pupils in your classes",
            columns: [
              "Roll no.",
              "Pupil",
              "Class",
              "Enrolment"
            ],
            rows: rosterRows,
            emptyMessage: "No pupils are currently enrolled in your assigned classes."
          });

          panels.push({
            id: "assignments",
            title: "Assignments",
            intro: "Work you have set, and what has come back.",
            kind: "records",
            records: due.map(function (item) {
              return {
                title:
                  ((item.subject && item.subject.name) || "Subject") +
                  " — " + (item.title || "Untitled assignment"),
                meta: "Due " + fmtDate(item.due_date),
                badge: {
                  text: "Due",
                  tone: "warn"
                },
                body:
                  item.description ||
                  ((item.class && item.class.name) || "")
              };
            }),
            emptyMessage: "You have no upcoming assignments."
          });

          panels.push({
            id: "results",
            title: "Enter results",
            intro: "Enter or update continuous assessment marks.",
            kind: "results",
            caption: "Results entry — " + (term ? term.name : ""),
            note: "Result entry is not connected to pupil records yet.",
            subjects: allSubjects.map(function (subject) {
              return subject.name;
            }),
            gradeKey: window.PORTAL_GRADE_KEY,
            results: {},
            rows: [],
            emptyMessage: "No pupil results are loaded yet."
          });

          panels.push({
            id: "materials",
            title: "Learning materials",
            intro: "E-learning and lesson materials shared with the school.",
            kind: "table",
            caption: "Materials you have shared",
            columns: ["Material", "Subject", "Shared", "Format"],
            rows: materials.map(function (item) {
              return [
                item.title || "—",
                (item.subject && item.subject.name) || "—",
                fmtDate(item.created_at) || "—",
                item.storage_path ? "File" : "Link"
              ];
            }),
            emptyMessage: "No learning materials have been shared yet."
          });

          panels.push({
            id: "announcements",
            title: "My announcements",
            intro: "Announcements created by your account.",
            kind: "records",
            records: announcements.map(function (item) {
              var published = item.status === "published";

              return {
                title: item.title || "Untitled announcement",
                meta:
                  "Posted " + fmtDate(item.created_at) +
                  " • " + (published ? "Published" : (item.status || "Draft")),
                badge: published
                  ? { text: "Published", tone: "ok" }
                  : { text: item.status || "Draft", tone: "muted" },
                body: item.body || ""
              };
            }),
            emptyMessage: "You have not created any announcements yet."
          });

          var presentToday = 0;
          var totalToday = 0;

          return {
            data: {
              role: "staff",
              roleLabel: "Staff Portal",
              person: {
                name: staff.full_name || "Staff",
                meta:
                  (staff.job_title || "Staff") +
                  " • Staff no. " + (staff.staff_no || "—")
              },
              stats: [
                {
                  label: "Classes assigned",
                  value: String(classIds.length),
                  hint: "across your teaching assignments",
                  tone: "muted"
                },
                {
                  label: "Attendance today",
                  value: presentToday + " of " + totalToday,
                  hint: "marked",
                  tone: "warn"
                },
                {
                  label: "Upcoming assignments",
                  value: String(due.length),
                  hint: due.length ? "not yet due" : "none upcoming",
                  tone: due.length ? "warn" : "muted"
                },
                {
                  label: "Marks to enter",
                  value: "0",
                  hint: "results are not connected yet",
                  tone: "alert"
                }
              ],
              panels: panels,
              metaTerm: term ? term.name : "",
              metaSession: ""
            },
            error: null
          };
        });
      });
    });
  };


  /* -------------------------------------------------------------------- ADMIN */
  PortalData.getAdminDashboard = function () {
    var client = c();
    if (!client) { return Promise.resolve(nc()); }
    return Promise.all([
      client.from("students").select("id,profile_id,admission_no,first_name,middle_name,last_name,date_of_birth,gender,status").is("deleted_at", null).order("first_name"),
      client.from("staff").select("id,profile_id,staff_no,full_name,job_title,status").eq("status", "active").order("full_name"),
      client.from("classes").select("id,name,level,arm").order("name"),
      client.from("admissions").select("id,applicant_name,guardian_name,class_applied,status,created_at,reviewed_by").order("created_at", { ascending: false }),
      client.from("fee_records").select("id,student_id,term_id,fee_type,amount_due_kobo,status", { count: "exact" }).is("archived_at", null),
      client.from("payments").select("id,fee_record_id,amount_kobo,paid_at,status", { count: "exact" }),
      client.from("announcements").select("id,title,body,audience,status,created_at").order("created_at", { ascending: false }),
      currentTerm(client),
      client.from("enrolments").select("student_id,class_id,session_id,status").eq("status", "active"),
      client.from("teaching_assignments").select("id,staff_id,class_id,subject_id,session_id,is_class_teacher,staff:staff(id,full_name,staff_no,status),classes:classes(id,name,level,arm),subject:subjects(id,name)").order("created_at"),
      client.from("subjects").select("id,name,code,is_active").order("name"),
      client.from("subject_classes").select("subject_id,class_id")
    ]).then(function (r) {
      
var failedQuery = r.find(function (item) {
  return item && item.error;
});

if (failedQuery) {
  return {
    data: null,
    error: {
      message: failedQuery.error.message ||
        "A database query failed. Check Supabase permissions and configuration."
    }
  };
}

var students = r[0].data || [];
var staffList = r[1].data || [];
var classes = r[2].data || [];
var admissions = r[3].data || [];
var fees = r[4];
var payments = r[5];
var announcements = r[6].data || [];
var term = r[7].data;
var enrolments = r[8].data || [];
var allTeachingAssignments = r[9].data || [];
var subjects = r[10].data || [];
var subjectClasses = r[11].data || [];
var currentEnrolments = term && term.session_id
  ? enrolments.filter(function (e) { return e.session_id === term.session_id; })
  : [];
var currentTeachingAssignments = term && term.session_id
  ? allTeachingAssignments.filter(function (a) { return a.session_id === term.session_id && a.staff && a.staff.status === "active"; })
  : [];
var assignmentsByClass = {};
var assignmentsByStaff = {};
currentTeachingAssignments.forEach(function (a) {
  (assignmentsByClass[a.class_id] = assignmentsByClass[a.class_id] || []).push(a);
  (assignmentsByStaff[a.staff_id] = assignmentsByStaff[a.staff_id] || []).push(a);
});
var enrolmentByStudent = {};
currentEnrolments.forEach(function (e) { enrolmentByStudent[e.student_id] = e; });

      var classById = {}; classes.forEach(function (c) { classById[c.id] = c; });
      var studentById = {}; students.forEach(function (s) { studentById[s.id] = s; });
      // Do not count invoices attached to soft-archived pupils in active school totals.
      var activeFeeRecords = (fees.data || []).filter(function (fee) {
        return !!studentById[fee.student_id];
      });

                  var totalFees = activeFeeRecords.reduce(function (sum, f) {
        return sum + Number(f.amount_due_kobo || 0) / 100;
      }, 0);

      var paymentsByFee = {};
      (payments.data || []).forEach(function (p) {
        if (p.status === "recorded") {
          paymentsByFee[p.fee_record_id] =
            (paymentsByFee[p.fee_record_id] || 0) + Number(p.amount_kobo || 0);
        }
      });

      var outstanding = activeFeeRecords.filter(function (f) {
        if (f.status === "paid" || f.status === "waived") return false;
        return Number(f.amount_due_kobo || 0) > (paymentsByFee[f.id] || 0);
      });

      var outstandingTotal = outstanding.reduce(function (sum, f) {
        var remainingKobo = Number(f.amount_due_kobo || 0) - (paymentsByFee[f.id] || 0);
        return sum + Math.max(0, remainingKobo) / 100;
      }, 0);
      var studentRows = students.map(function (s) {
        return [
          s.admission_no || "—",
          [s.first_name, s.middle_name, s.last_name].filter(Boolean).join(" ") || "—",
          (enrolmentByStudent[s.id] && classById[enrolmentByStudent[s.id].class_id] ? classById[enrolmentByStudent[s.id].class_id].name : "Unassigned"),
          (s.status || "unknown").toUpperCase()
        ];
      });

      var staffRows = staffList.map(function (s) {
        return [
          s.staff_no || "—",
          s.full_name || "—",
          s.job_title || "—",
          (assignmentsByStaff[s.id] || []).map(function (a) { return a.classes && a.classes.name ? a.classes.name : (classById[a.class_id] ? classById[a.class_id].name : ""); }).filter(Boolean).filter(function (name, index, all) { return all.indexOf(name) === index; }).join(", ") || "Unassigned",
          (s.status || "unknown").toUpperCase()
        ];
      });

      var classRows = classes.map(function (c) {
        var classAssignments = assignmentsByClass[c.id] || [];
        var classTeachers = classAssignments.filter(function (a) { return a.is_class_teacher; })
          .map(function (a) { return a.staff && a.staff.full_name ? a.staff.full_name : "Assigned teacher"; })
          .filter(function (name, index, all) { return all.indexOf(name) === index; });
        var teacherNames = classTeachers.length ? classTeachers :
          classAssignments.map(function (a) { return a.staff && a.staff.full_name ? a.staff.full_name : ""; })
            .filter(function (name, index, all) { return name && all.indexOf(name) === index; });
        return [
          c.name || "—",
          [(c.level === "Basic" ? "Primary" : c.level), c.arm].filter(Boolean).join(" ") || "—",
          teacherNames.join(", ") || "Not assigned",
          String(currentEnrolments.filter(function (e) { return e.class_id === c.id; }).length)
        ];
      });

      var admissionRows = admissions.map(function (a) {
        return [
          "ADM-" + String(a.id).slice(0, 8).toUpperCase(),
          a.applicant_name || "—",
          a.class_applied || "—",
          fmtDate(a.created_at),
          (a.status || "").toUpperCase()
        ];
      });
        var feeRows = activeFeeRecords.map(function (f) {
        return [
          "FR-" + String(f.id).padStart(4, "0"),
          studentById[f.student_id]
  ? [studentById[f.student_id].first_name, studentById[f.student_id].middle_name, studentById[f.student_id].last_name].filter(Boolean).join(" ")
  : "—",
          (f.fee_type || "School fee") + " (" + (term ? term.name : "") + ")",
          money(Number(f.amount_due_kobo || 0) / 100),
          (f.status || "").toUpperCase()
        ];
      });
      var announcementRecords = announcements.map(function (a) {
        return {
          title: a.title,
          meta: "Posted " + fmtDate(a.created_at) + " • " + (a.audience || "all"),
          badge: a.status === "published" ? { text: "Published", tone: "ok" } : { text: "Draft", tone: "muted" },
          body: a.body || ""
        };
      });

      var panels = [
        {
          id: "enrol-students", title: "Enrol a student",
          intro: "Create the student's portal account, generate their permanent student number and enrol them in a class.",
          kind: "enrolment", classes: classes, sessionId: term ? term.session_id : null,
          emptyMessage: "Set the current academic session before enrolling students."
        },
        {
          id: "pupils", title: "Manage pupils", intro: "Add, move, update or archive pupil records. Archived pupils lose portal access, while their academic history is preserved.",
          kind: "table", caption: "All pupils on roll",
          columns: ["Student no.", "Student", "Class", "Status"],
          rows: studentRows,
          rowIds: students.map(function (s) { return s.id; }),
          emptyMessage: "No pupils match this search."
        },
        {
          id: "staff", title: "Manage staff", intro: "Staff records, roles and class allocations.",
          kind: "table", caption: "All staff",
          columns: ["Staff no.", "Name", "Class / teaching role", "Classes", "Status"],
          rows: staffRows,
          rowIds: staffList.map(function (s) { return s.id; }),
          emptyMessage: "No staff records match this search."
        },
        {
          id: "classes", title: "Manage classes", intro: "Open classes, class teachers and pupil counts.",
          kind: "table", caption: "All classes",
          columns: ["Class", "Level", "Teacher", "Pupils"],
          rows: classRows,
          rowIds: classes.map(function (item) { return item.id; }),
          actions: ["add"],
          emptyMessage: "No classes have been created yet."
        },
        {
          id: "admissions", title: "Admissions applications", intro: "Every application and the stage it has reached.",
          kind: "table", caption: "All applications",
          columns: ["Reference", "Applicant", "Class applied for", "Submitted", "Status"],
          rows: admissionRows,
          actions: [],
          emptyMessage: "No applications have been received."
        },
        {
          id: "fees", title: "Fees, invoices and payments", intro: "Invoices raised for the term and payments recorded against them.",
          kind: "table", caption: "All fee records",
          columns: ["Invoice", "Pupil", "Description", "Amount", "Status"],
          rows: feeRows,
          actions: [],
          emptyMessage: "No invoices have been raised this term."
        },
        {
          id: "announcements", title: "School announcements", intro: "Publish a notice to every portal, or to a single class.",
          kind: "records",
          records: announcementRecords,
          actions: ["add", "edit", "delete"],
          emptyMessage: "You have not published any announcements yet."
        }
      ];

      return {
        data: {
          role: "admin",
          roleLabel: "Administrator Portal",
          person: { name: "Administrator", meta: "Office and records" },
          stats: [
            { label: "Pupils on roll", value: String(students.length), hint: "across all classes", tone: "good" },
            { label: "Staff", value: String(staffList.length), hint: "teaching and support" },
            { label: "Fees outstanding", value: money(outstandingTotal) || "—", hint: outstanding.length + " unpaid invoices", tone: "alert" },
            { label: "Open applications", value: String(admissions.filter(function (a) { return a.status === "new" || a.status === "reviewing"; }).length), hint: "awaiting decision", tone: "warn" }],
          panels: panels,
          adminStudents: students,
          adminStaff: staffList,
          adminClasses: classes,
          adminEnrolments: currentEnrolments,
          adminSessionId: term ? term.session_id : null,
          adminTeachingAssignments: currentTeachingAssignments,
          adminSubjects: subjects,
          adminSubjectClasses: subjectClasses,
          metaTerm: term ? term.name : "",
          metaSession: ""
        },
        error: null
      };
    });
  };

  PortalData.getDashboard = function (role) {
    if (role === "student") { return PortalData.getStudentDashboard(); }
    if (role === "parent") { return PortalData.getParentDashboard(); }
    if (role === "staff") { return PortalData.getStaffDashboard(); }
    if (role === "admin") { return PortalData.getAdminDashboard(); }
    return Promise.resolve({ data: null, error: { message: 'Unknown portal role: "' + role + '".' } });
  };

  /* ---- CRUD: pupils (admin) ---- */
  PortalData.enrolStudent = function (payload) {
    var client = c();
    if (!client) return Promise.resolve(nc());
    return client.functions.invoke("student-enrolment", { body: payload }).then(function (res) {
      if (res.error) return { data: null, error: { message: res.error.message || "Student enrolment failed." } };
      if (res.data && res.data.error) return { data: null, error: { message: res.data.error } };
      return { data: res.data && res.data.data ? res.data.data : res.data, error: null };
    });
  };
  PortalData.createStudent = function (payload) {
    return PortalData.enrolStudent(payload);
  };
  PortalData.resetStudentLogin = function (studentId) {
    var client = c();
    if (!client) return Promise.resolve(nc());
    return client.functions.invoke("student-login-reset", { body: { student_id: studentId } }).then(function (res) {
      if (res.error) return { data: null, error: { message: res.error.message || "Student password reset failed." } };
      if (res.data && res.data.error) return { data: null, error: { message: res.data.error } };
      return { data: res.data && res.data.data ? res.data.data : res.data, error: null };
    });
  };
  PortalData.archiveStudent = function (studentId) {
    var client = c();
    if (!client) return Promise.resolve(nc());
    return client.functions.invoke("student-archive", { body: { student_id: studentId } }).then(function (res) {
      if (res.error) return { data: null, error: { message: res.error.message || "Student archive failed." } };
      if (res.data && res.data.error) return { data: null, error: { message: res.data.error } };
      return { data: res.data && res.data.data ? res.data.data : res.data, error: null };
    });
  };
  PortalData.archiveStaff = function (staffId, sessionId) {
    var client = c();
    if (!client) return Promise.resolve(nc());
    return client.functions.invoke("staff-archive", {
      body: { staff_id: staffId, session_id: sessionId || null }
    }).then(function (res) {
      if (res.error) return { data: null, error: { message: res.error.message || "Staff access removal failed." } };
      if (res.data && res.data.error) return { data: null, error: { message: res.data.error } };
      return { data: res.data && res.data.data ? res.data.data : res.data, error: null };
    });
  };
  PortalData.updateStudent = function (id, payload) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    var studentPayload = Object.assign({}, payload);
    var selectedClassId = studentPayload.class_id || "";
    delete studentPayload.class_id;
    return client.from("students").update(studentPayload).eq("id", id).select("id,profile_id").single()
      .then(function (res) {
        if (res.error || !res.data) return res;
        var profileUpdate = res.data.profile_id
          ? client.from("profiles").update({ full_name: [payload.first_name, payload.middle_name, payload.last_name].filter(Boolean).join(" ") }).eq("id", res.data.profile_id)
          : Promise.resolve({ error: null });
        return profileUpdate.then(function (profileRes) {
          if (profileRes.error) return { data: null, error: profileRes.error };
          return currentTerm(client).then(function (termRes) {
            if (termRes.error) return { data: null, error: termRes.error };
            if (!termRes.data || !termRes.data.session_id) {
              return selectedClassId
                ? { data: null, error: { message: "Set the current academic session before assigning a class." } }
                : { data: res.data, error: null };
            }
            var sessionId = termRes.data.session_id;
            if (selectedClassId) {
              return client.from("enrolments").upsert({
                student_id: id, class_id: selectedClassId, session_id: sessionId, status: "active"
              }, { onConflict: "student_id,session_id" }).select().single()
                .then(function (enrolRes) { return enrolRes.error ? { data: null, error: enrolRes.error } : { data: res.data, error: null }; });
            }
            return client.from("enrolments").update({ status: "withdrawn" })
              .eq("student_id", id).eq("session_id", sessionId).eq("status", "active")
              .then(function (enrolRes) { return enrolRes.error ? { data: null, error: enrolRes.error } : { data: res.data, error: null }; });
          });
        });
      });
  };
  PortalData.deleteStudent = function (id) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    return client.from("students").delete().eq("id", id);
  };

  /* ---- CRUD: staff (admin) ---- */
  PortalData.createStaff = function (payload) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    return client.from("staff").insert(payload).select().single();
  };
  PortalData.updateStaff = function (id, payload) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    return client.from("staff").update(payload).eq("id", id).select("id,profile_id").single()
      .then(function (res) {
        if (res.error || !res.data || !res.data.profile_id || !payload.full_name) return res;
        return client.from("profiles").update({ full_name: payload.full_name })
          .eq("id", res.data.profile_id).then(function (profileRes) {
            return profileRes.error ? { data: null, error: profileRes.error } : { data: res.data, error: null };
          });
      });
  };
  // Compatibility alias: staff removal is always a soft archive, never a hard delete.
  PortalData.deleteStaff = function (id) {
    var sessionId = window.PortalDashboard && window.PortalDashboard.config
      ? window.PortalDashboard.config.adminSessionId : null;
    return PortalData.archiveStaff(id, sessionId);
  };
  PortalData.setStaffTeachingAssignment = function (staffId, payload) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    return client.rpc("admin_set_staff_teaching_assignment", {
      p_staff_id: staffId,
      p_class_id: payload.class_id,
      p_subject_id: payload.subject_id,
      p_is_class_teacher: Boolean(payload.is_class_teacher),
      p_assigned: payload.assigned !== false
    }).then(function (res) {
      if (res.error) return { data: null, error: res.error };
      return invokeCbt("admin.sync_teacher_assignments", {
        session_id: (window.PortalDashboard && window.PortalDashboard.config && window.PortalDashboard.config.adminSessionId) || null
      }).then(function () {
        return { data: true, error: null };
      }).catch(function (error) {
        return { data: null, error: { message: "School assignment saved, but CBT teacher synchronization failed: " + (error.message || "Unknown error") } };
      });
    });
  };

  /* ---- Classes, current-session enrolments and teacher assignments ---- */
  PortalData.saveClassRoster = function (payload) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    return client.rpc("admin_save_class_roster", {
      p_class_id: payload.id || null,
      p_name: payload.name,
      p_level: payload.level,
      p_arm: payload.arm || null,
      p_session_id: payload.session_id || null,
      p_student_ids: payload.student_ids || [],
      p_teacher_assignments: payload.teacher_assignments || []
    }).then(function (res) {
      if (res.error) return { data: null, error: res.error };
      if (!payload.session_id) return { data: res.data, error: null };
      return invokeCbt("admin.sync_students").then(function () {
        return invokeCbt("admin.sync_teacher_assignments", { session_id: payload.session_id });
      }).then(function () {
        return { data: res.data, error: null };
      }).catch(function (error) {
        return { data: null, error: { message: "School records were saved, but CBT synchronization failed: " + (error.message || "Unknown error") } };
      });
    });
  };

  PortalData.deleteClass = function (id) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    return invokeCbt("admin.dashboard").then(function (dashboard) {
      var usedByExam = (dashboard.exams || []).some(function (exam) { return exam.class_id === id; });
      if (usedByExam) {
        throw new Error("This class is used by a CBT examination. Keep it in the school records.");
      }
      return client.from("classes").delete().eq("id", id).select("id").maybeSingle();
    }).then(function (res) {
      if (res.error) return { data: null, error: res.error };
      if (!res.data) return { data: null, error: { message: "The class was not deleted. Check your administrator access." } };
      return { data: res.data, error: null };
    }).catch(function (error) {
      return { data: null, error: { message: error.message || "Could not delete this class." } };
    });
  };

  /* ---- CRUD: announcements (admin) ---- */
  PortalData.createAnnouncement = function (payload) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    return client.from("announcements").insert(payload).select().single();
  };
  PortalData.updateAnnouncement = function (id, payload) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    return client.from("announcements").update(payload).eq("id", id).select().single();
  };
  PortalData.deleteAnnouncement = function (id) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    return client.from("announcements").delete().eq("id", id);
  };

  /* ---- Admissions -> Edge Function (service role, never browser) ---- */
  PortalData.submitAdmission = function (payload) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    var url = SUPABASE_URL.replace(/\/$/, "") + "/functions/v1/admissions";
    return fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: SUPABASE_PUBLISHABLE_KEY,
        Authorization: "Bearer " + SUPABASE_PUBLISHABLE_KEY
      },
      body: JSON.stringify(payload)
    }).then(function (res) {
      return res.json().then(function (body) {
        return { data: body, error: res.ok ? null : (body && body.error ? body.error : { message: "Admission submission failed." }) };
      });
    }, function (err) {
      return { data: null, error: { message: (err && err.message) || "Network error." } };
    });
  };

  /* ---- Staff: attendance register ---- */
  PortalData.getClassStudents = function (classId) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    return currentTerm(client).then(function (termRes) {
      if (termRes.error) return { data: null, error: termRes.error };
      if (!termRes.data || !termRes.data.session_id) return { data: [], error: null };
      return client.from("enrolments")
        .select("id,student:students!inner(id,admission_no,first_name,middle_name,last_name,status,deleted_at)")
        .eq("class_id", classId)
        .eq("session_id", termRes.data.session_id)
        .eq("status", "active")
        .order("created_at")
        .then(function (res) {
          if (res.error) return res;
          return {
            data: (res.data || []).filter(function (row) {
              return row.student && row.student.status === "active" && !row.student.deleted_at;
            }).map(function (row) {
              var student = row.student;
              return {
                id: row.id,
                admission_number: student.admission_no,
                full_name: [student.first_name, student.middle_name, student.last_name].filter(Boolean).join(" ")
              };
            }),
            error: null
          };
        });
    });
  };
  PortalData.getAttendanceRows = function (enrolmentIds, date) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    if (!enrolmentIds || !enrolmentIds.length) return Promise.resolve({ data: [], error: null });
    return client.from("attendance")
      .select("id,enrolment_id,attendance_date,status,marked_by,note")
      .in("enrolment_id", enrolmentIds)
      .eq("attendance_date", date);
  };
  PortalData.upsertAttendance = function (rows) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    return client.from("attendance").upsert(rows, { onConflict: "enrolment_id,attendance_date" });
  };

  /* ---- Staff: results entry ---- */
  PortalData.getResultsGrid = function (classId, subjectId, termId) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    return client.from("results")
      .select("id,enrolment_id,subject_id,term_id,score,max_score,grade,status,enrolment:enrolments!inner(id,student:students!inner(id,admission_number,full_name))")
      .eq("class_id", classId)
      .eq("subject_id", subjectId)
      .eq("term_id", termId);
  };
  PortalData.saveResult = function (id, payload) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    return client.from("results").update(payload).eq("id", id).select().single();
  };

  /* ---- Admin lookups used by forms ---- */
  PortalData.getAcademicSessions = function () {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    return client.from("academic_sessions").select("id,name,start_date,end_date,is_current").order("start_date", { ascending: false });
  };
  PortalData.getAcademicTerms = function () {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    return client.from("terms").select("id,session_id,name,start_date,end_date,is_current").order("start_date", { ascending: false });
  };
  PortalData.activateAcademicSession = function (payload) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    return client.from("academic_sessions").select("id").eq("name", payload.name).maybeSingle()
      .then(function (existing) {
        if (existing.error) return { data: null, error: existing.error };
        var save = existing.data
          ? client.from("academic_sessions").update({ start_date: payload.start_date, end_date: payload.end_date, is_current: true }).eq("id", existing.data.id).select("id").single()
          : client.from("academic_sessions").insert({ name: payload.name, start_date: payload.start_date, end_date: payload.end_date, is_current: true }).select("id").single();
        return save.then(function (saved) {
          if (saved.error || !saved.data) return { data: null, error: saved.error || { message: "Could not save academic session." } };
          var sessionId = saved.data.id;
          return client.from("academic_sessions").update({ is_current: false }).neq("id", sessionId)
            .then(function (clearSessions) {
              if (clearSessions.error) return { data: null, error: clearSessions.error };
              return client.from("terms").update({ is_current: false }).eq("is_current", true)
                .then(function (clearTerms) {
                  if (clearTerms.error) return { data: null, error: clearTerms.error };
                  return client.from("terms").insert({
                    session_id: sessionId, name: payload.term_name,
                    start_date: payload.term_start_date, end_date: payload.term_end_date, is_current: true
                  }).select("id").single();
                }).then(function (termResult) {
                  if (termResult.error) return { data: null, error: termResult.error };
                  return { data: { session_id: sessionId, term_id: termResult.data.id }, error: null };
                });
            });
        });
      });
  };

  PortalData.getSubjects = function () {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    return client.from("subjects").select("id,name").order("name");
  };
  PortalData.createSubject = function (payload) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    payload = Object.assign({}, payload || {});
    var name = String(payload.name || "").trim();
    if (!name) {
      return Promise.resolve({ data: null, error: { message: "Enter a subject name." } });
    }
    return client.from("subjects").select("id,name,code").then(function (existing) {
      if (existing.error) return existing;
      var rows = existing.data || [];
      var duplicate = rows.find(function (row) {
        return String(row.name || "").trim().toLowerCase() === name.toLowerCase();
      });
      if (duplicate) {
        return { data: null, error: { message: name + " already exists. Use its Edit button to assign or change the classes instead of adding it again." } };
      }
      var usedCodes = rows.map(function (row) { return String(row.code || "").toUpperCase(); });
      var base = String(payload.code || name.toUpperCase().replace(/[^A-Z0-9]+/g, "")).replace(/[^A-Z0-9]/gi, "").toUpperCase();
      if (!base) base = "SUBJECT";
      base = base.slice(0, 10);
      var code = base;
      var suffix = 2;
      while (usedCodes.indexOf(code) !== -1) {
        var ending = String(suffix++);
        code = base.slice(0, 10 - ending.length) + ending;
      }
      payload.name = name;
      payload.code = code;
      return client.from("subjects").insert(payload).select("id,name,code,is_active").single();
    });
  };
  PortalData.updateSubject = function (id, payload) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    return client.from("subjects").update(payload).eq("id", id).select("id,name,code,is_active").single();
  };
  PortalData.deleteSubject = function (id) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    return client.from("subjects").delete().eq("id", id);
  };
  PortalData.setSubjectClasses = function (subjectId, classIds) {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    var ids = Array.isArray(classIds) ? classIds.filter(Boolean) : [];
    if (!ids.length) {
      return client.from("subject_classes").delete().eq("subject_id", subjectId);
    }
    return client.from("subject_classes")
      .upsert(ids.map(function (classId) { return { subject_id: subjectId, class_id: classId }; }),
        { onConflict: "subject_id,class_id", ignoreDuplicates: true })
      .then(function (saved) {
        if (saved.error) return saved;
        return client.from("subject_classes").delete().eq("subject_id", subjectId)
          .not("class_id", "in", "(" + ids.join(",") + ")");
      });
  };
  PortalData.getParentNames = function () {
    var client = c(); if (!client) { return Promise.resolve(nc()); }
    return client.from("profiles").select("id,full_name").eq("role", "parent");
  };


  PortalData.getParentProfiles = function () {
    var client = c(); if (!client) return Promise.resolve(nc());
    return client.from("profiles").select("id,email,full_name,phone")
      .eq("role", "parent").eq("is_active", true).order("full_name");
  };
  PortalData.getStudentParentLinks = function (studentId) {
    var client = c(); if (!client) return Promise.resolve(nc());
    return client.from("parent_students")
      .select("parent_id,relationship,is_primary,parents!inner(id,profile_id,full_name,phone)")
      .eq("student_id", studentId);
  };
  PortalData.manageParent = function (payload) {
    var client = c(); if (!client) return Promise.resolve(nc());
    return client.functions.invoke("parent-management", { body: payload }).then(function (res) {
      if (res.error) return { data: null, error: { message: res.error.message || "Parent link could not be saved." } };
      if (res.data && res.data.error) return { data: null, error: { message: res.data.error } };
      return { data: res.data && res.data.data ? res.data.data : res.data, error: null };
    });
  };

  window.PortalData = PortalData;

  /* School curriculum policy only (not pupil data): the grade key shown on
     report-card screens. */
  window.PORTAL_GRADE_KEY = [
    { grade: "A", meaning: "Excellent" },
    { grade: "B", meaning: "Very good" },
    { grade: "C", meaning: "Good" },
    { grade: "D", meaning: "Fair" },
    { grade: "E", meaning: "Needs improvement" }
  ];
})();
