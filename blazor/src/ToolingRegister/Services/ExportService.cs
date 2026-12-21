using ToolingRegister.Data;
using ToolingRegister.Domain;

namespace ToolingRegister.Services;

/// <summary>Builds the "Export" .xlsx: one row per tool, sorted by location then bay.</summary>
public static class ExportService
{
    static readonly string[] Headers =
        ["Location", "Bay", "Date", "Order #", "Qty", "Description", "Assigned to", "Vendor / supplier", "Delivery docket #", "Serial / engraved code", "Status", "Section", "Notes"];
    static readonly double[] Widths = [16, 10, 11, 11, 5, 60, 22, 24, 16, 22, 16, 18, 30];

    public static byte[] Build(IEnumerable<Tool> tools, string sheetName)
    {
        var rows = tools
            .OrderBy(t => t.Site, StringComparer.OrdinalIgnoreCase)
            .ThenBy(t => Bays.Info(t.Bay).Key, NaturalComparer.Instance)
            .ThenByDescending(t => t.PurchaseDate ?? DateOnly.MinValue)
            .Select(t => new object?[]
            {
                t.Site, t.Bay, t.PurchaseDate is { } d ? d : t.DateRaw, t.OrderNo, t.Qty, t.Description, t.AssignedTo,
                t.Vendor, t.Docket, t.Serial, t.Status, t.Section, t.Notes,
            });
        return XlsxWriter.Write(sheetName, Headers, rows, Widths);
    }

    public static string FileName(string name) =>
        $"Tooling Register - {string.Concat(name.Where(c => char.IsLetterOrDigit(c) || c is ' ' or '.' or '-' or '_')).Trim()} - {DateTime.Now:yyyy-MM-dd}.xlsx";
}

/// <summary>Per-circuit toast messages shown bottom-right by &lt;Toast /&gt; in the layout.</summary>
public class ToastService
{
    public event Action<string, bool>? OnShow;
    public void Show(string message) => OnShow?.Invoke(message, false);
    public void Error(string message) => OnShow?.Invoke(message, true);
}

/// <summary>Tells open pages that the register changed (tool saved, import done) so the sidebar counts refresh.</summary>
public class RegisterEvents
{
    public event Action? Changed;
    public void RaiseChanged() => Changed?.Invoke();
}
