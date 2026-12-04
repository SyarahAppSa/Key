namespace Miftah.Api.Data;

/// <summary>قيمة حقل في طلب التسجيل ومصدرها: المستند (مع اسمه وصفحته) أو العميل</summary>
public class FieldValue
{
    public string? Value { get; set; }
    public string Source { get; set; } = "document"; // document | customer
    public string? DocName { get; set; }
    public int? Page { get; set; }
    public bool Guessed { get; set; }
    public List<Candidate>? Conflicts { get; set; }
}
public record Candidate(string Value, string DocName, int Page);

public class Registration
{
    public Guid Id { get; set; }
    public string Ref { get; set; } = "";
    public string SessionId { get; set; } = "";
    public string Status { get; set; } = "active"; // active | completed | blocked
    public Dictionary<string, FieldValue> Fields { get; set; } = [];
    public List<string> Managers { get; set; } = [];
    public string? ReviewHash { get; set; }
    public DateTimeOffset? ReviewedAt { get; set; }
    public DateTimeOffset? PhoneVerifiedAt { get; set; }
    public string? VerifiedPhone { get; set; }
    public string? AccountMode { get; set; } // created | linked
    public string? SyarahAccountId { get; set; }
    public string? SyarahUserId { get; set; }
    public string? AccountStatus { get; set; }
    public bool RequireDriver { get; set; }
    public bool RequireNfc { get; set; }
    public string? ExistingAccountId { get; set; }
    public string? ExistingMaskedPhone { get; set; }
    public string? LinkRequestId { get; set; }
    public string? FirstVehicleId { get; set; }
    public string? FirstVehiclePlate { get; set; }
    public string? FirstVehicleFuel { get; set; }
    public string? PolicyPeriod { get; set; }
    public decimal? PolicyLiters { get; set; }
    public string? DriverId { get; set; }
    public string? ReadinessJson { get; set; }
    public bool Ready { get; set; }
    public string? LastError { get; set; }
    public string? AssignedStaffId { get; set; }
    public DateTimeOffset? FirstUploadAt { get; set; }
    public DateTimeOffset? FirstVehicleSavedAt { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
    public uint Version { get; set; }
    public List<RegDocument> Documents { get; set; } = [];
}

public class RegDocument
{
    public Guid Id { get; set; }
    public Guid RegistrationId { get; set; }
    public string Kind { get; set; } = "unknown";
    public string FileName { get; set; } = "";
    public string Mime { get; set; } = "";
    public long Size { get; set; }
    public string Sha256 { get; set; } = "";
    public string StorageKey { get; set; } = "";
    public string Status { get; set; } = "stored"; // stored | read | needs_review | rejected | pending_read
    public int? Pages { get; set; }
    public string? Method { get; set; }
    public string? ExtractionJson { get; set; }
    public string? Error { get; set; }
    public List<string> Flags { get; set; } = [];
    public bool Replaced { get; set; }
    public int ReadMs { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

/// <summary>كل خطوة تُنفذ في سيارة آب لها سجل واحد ومفتاح منع تكرار ثابت؛ الاستئناف يبدأ من آخر خطوة لم تنجح</summary>
public class StepRun
{
    public long Id { get; set; }
    public Guid RegistrationId { get; set; }
    public string Step { get; set; } = "";
    public string IdempotencyKey { get; set; } = "";
    public string Status { get; set; } = "started"; // started | succeeded | failed
    public int Attempts { get; set; }
    public string? Error { get; set; }
    public string? ResultJson { get; set; }
    public DateTimeOffset StartedAt { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
}

public class OtpChallenge
{
    public Guid Id { get; set; }
    public string Purpose { get; set; } = ""; // phone | resume | login
    public string Target { get; set; } = "";
    public Guid? RegistrationId { get; set; }
    public string CodeHash { get; set; } = "";
    public DateTimeOffset ExpiresAt { get; set; }
    public int Attempts { get; set; }
    public DateTimeOffset? ConsumedAt { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

public class PortalUser
{
    public string Id { get; set; } = "";
    public string SyarahAccountId { get; set; } = "";
    public string? SyarahUserId { get; set; }
    public string Name { get; set; } = "";
    public string Phone { get; set; } = "";
    public string Role { get; set; } = "owner"; // owner | admin | viewer
    public string AccountName { get; set; } = "";
    public DateTimeOffset CreatedAt { get; set; }
}

public class ImportBatch
{
    public Guid Id { get; set; }
    public string AccountId { get; set; } = "";
    public string UserId { get; set; } = "";
    public string Kind { get; set; } = "vehicles";
    public string Status { get; set; } = "preview"; // preview | running | completed | completed_with_errors
    public string FileSha256 { get; set; } = "";
    public string RowsJson { get; set; } = "[]";
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset? FinishedAt { get; set; }
}

public class ReportSchedule
{
    public Guid Id { get; set; }
    public string AccountId { get; set; } = "";
    public string CreatedBy { get; set; } = "";
    public string Frequency { get; set; } = "weekly"; // daily | weekly | monthly
    public int Hour { get; set; } = 8;
    public string Channel { get; set; } = "email"; // email | whatsapp
    public string Target { get; set; } = "";
    public string Status { get; set; } = "active"; // active | paused
    public DateTimeOffset NextRunAt { get; set; }
    public DateTimeOffset? LastRunAt { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

public class OutboxMessage
{
    public long Id { get; set; }
    public string DedupeKey { get; set; } = "";
    public string Channel { get; set; } = "sms"; // sms | email | whatsapp
    public string To { get; set; } = "";
    public string? Subject { get; set; }
    public string Body { get; set; } = "";
    public string Status { get; set; } = "pending"; // pending | sent | failed
    public int Attempts { get; set; }
    public string? Error { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset? SentAt { get; set; }
}

public class StaffUser { public string Id { get; set; } = ""; public string Name { get; set; } = ""; public string Role { get; set; } = "support"; public bool Active { get; set; } = true; public string? KeyHash { get; set; } public DateTimeOffset CreatedAt { get; set; } }

public class AuditEntry
{
    public long Id { get; set; }
    public DateTimeOffset At { get; set; }
    public string Actor { get; set; } = "";
    public string? Role { get; set; }
    public string Action { get; set; } = "";
    public string? Target { get; set; }
    public string? Reason { get; set; }
    public string Result { get; set; } = "ok";
    public string? Detail { get; set; }
}

public class ControlFlag { public string Key { get; set; } = ""; public string Value { get; set; } = ""; public string? Reason { get; set; } public string? UpdatedBy { get; set; } public DateTimeOffset UpdatedAt { get; set; } }

/// <summary>قياس الأسئلة واستدعاءات النماذج: النية والمصدر والزمن فقط، بلا نص السؤال</summary>
public class InquiryLog { public long Id { get; set; } public string? AccountId { get; set; } public string Intent { get; set; } = ""; public string Source { get; set; } = "system"; public string? Provider { get; set; } public int Ms { get; set; } public bool Ok { get; set; } public DateTimeOffset At { get; set; } }
