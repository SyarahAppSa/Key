using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace Miftah.Api.Data;

public class MiftahDb(DbContextOptions<MiftahDb> o) : DbContext(o)
{
    public DbSet<Registration> Registrations => Set<Registration>();
    public DbSet<RegDocument> Documents => Set<RegDocument>();
    public DbSet<StepRun> StepRuns => Set<StepRun>();
    public DbSet<OtpChallenge> Otps => Set<OtpChallenge>();
    public DbSet<PortalUser> PortalUsers => Set<PortalUser>();
    public DbSet<ImportBatch> ImportBatches => Set<ImportBatch>();
    public DbSet<ReportSchedule> ReportSchedules => Set<ReportSchedule>();
    public DbSet<OutboxMessage> Outbox => Set<OutboxMessage>();
    public DbSet<StaffUser> Staff => Set<StaffUser>();
    public DbSet<AuditEntry> Audit => Set<AuditEntry>();
    public DbSet<ControlFlag> Controls => Set<ControlFlag>();
    public DbSet<InquiryLog> Inquiries => Set<InquiryLog>();

    static readonly JsonSerializerOptions J = new(JsonSerializerDefaults.Web);

    protected override void OnModelCreating(ModelBuilder b)
    {
        b.Entity<Registration>(e =>
        {
            e.HasIndex(x => x.Ref).IsUnique();
            e.HasIndex(x => x.SessionId);
            e.HasIndex(x => new { x.Status, x.UpdatedAt });
            e.Property(x => x.Fields).HasColumnType("jsonb").HasConversion(
                v => JsonSerializer.Serialize(v, J), v => JsonSerializer.Deserialize<Dictionary<string, FieldValue>>(v, J) ?? new(),
                new Microsoft.EntityFrameworkCore.ChangeTracking.ValueComparer<Dictionary<string, FieldValue>>((a, c) => JsonSerializer.Serialize(a, J) == JsonSerializer.Serialize(c, J), v => JsonSerializer.Serialize(v, J).GetHashCode(), v => JsonSerializer.Deserialize<Dictionary<string, FieldValue>>(JsonSerializer.Serialize(v, J), J)!));
            e.Property(x => x.Managers).HasColumnType("jsonb").HasConversion(
                v => JsonSerializer.Serialize(v, J), v => JsonSerializer.Deserialize<List<string>>(v, J) ?? new(),
                new Microsoft.EntityFrameworkCore.ChangeTracking.ValueComparer<List<string>>((a, c) => a!.SequenceEqual(c!), v => v.Aggregate(0, (h, s) => HashCode.Combine(h, s)), v => v.ToList()));
            e.Property(x => x.Version).IsRowVersion(); // xmin: منع الكتابة المتزامنة على نفس الطلب
            e.HasMany(x => x.Documents).WithOne().HasForeignKey(d => d.RegistrationId);
        });
        b.Entity<RegDocument>(e =>
        {
            e.HasIndex(x => new { x.RegistrationId, x.Sha256 });
            e.Property(x => x.Flags).HasColumnType("jsonb").HasConversion(
                v => JsonSerializer.Serialize(v, J), v => JsonSerializer.Deserialize<List<string>>(v, J) ?? new(),
                new Microsoft.EntityFrameworkCore.ChangeTracking.ValueComparer<List<string>>((a, c) => a!.SequenceEqual(c!), v => v.Aggregate(0, (h, s) => HashCode.Combine(h, s)), v => v.ToList()));
            e.Property(x => x.ExtractionJson).HasColumnType("jsonb");
        });
        b.Entity<StepRun>(e => { e.HasIndex(x => new { x.RegistrationId, x.Step }).IsUnique(); e.HasIndex(x => new { x.Status, x.UpdatedAt }); e.Property(x => x.ResultJson).HasColumnType("jsonb"); });
        b.Entity<OtpChallenge>().HasIndex(x => new { x.Target, x.CreatedAt });
        b.Entity<PortalUser>().HasIndex(x => x.Phone);
        b.Entity<ReportSchedule>().HasIndex(x => new { x.Status, x.NextRunAt });
        b.Entity<OutboxMessage>(e => { e.HasIndex(x => x.DedupeKey).IsUnique(); e.HasIndex(x => new { x.Status, x.CreatedAt }); });
        b.Entity<AuditEntry>().HasIndex(x => x.At);
        b.Entity<ControlFlag>().HasKey(x => x.Key);
        b.Entity<InquiryLog>().HasIndex(x => x.At);
    }
}
