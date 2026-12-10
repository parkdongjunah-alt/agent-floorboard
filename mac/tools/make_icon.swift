// Временный значок приложения: рисуется CoreGraphics, без внешних файлов. Итоговый значок будет позже.
//   swiftc make_icon.swift -o make_icon && ./make_icon <папка.iconset>
import AppKit

func render(_ px: Int) -> Data? {
    let s = CGFloat(px)
    guard let ctx = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0,
                              space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
    // фон — скруглённый квадрат с вертикальным градиентом (сумерки)
    let inset = s * 0.08, r = s * 0.2
    let bg = CGPath(roundedRect: CGRect(x: inset, y: inset, width: s - 2 * inset, height: s - 2 * inset), cornerWidth: r, cornerHeight: r, transform: nil)
    ctx.saveGState()
    ctx.addPath(bg); ctx.clip()
    let grad = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: [
        CGColor(red: 0.98, green: 0.62, blue: 0.36, alpha: 1), CGColor(red: 0.36, green: 0.30, blue: 0.55, alpha: 1),
        CGColor(red: 0.10, green: 0.13, blue: 0.26, alpha: 1)] as CFArray, locations: [0, 0.45, 1])!
    ctx.drawLinearGradient(grad, start: CGPoint(x: 0, y: inset), end: CGPoint(x: 0, y: s - inset), options: [])
    // здание
    let bw = s * 0.46, bh = s * 0.56, bx = (s - bw) / 2, by = inset
    ctx.setFillColor(CGColor(red: 0.13, green: 0.15, blue: 0.22, alpha: 1))
    ctx.fill(CGRect(x: bx, y: by, width: bw, height: bh))
    ctx.setFillColor(CGColor(red: 0.18, green: 0.21, blue: 0.30, alpha: 1))
    ctx.fill(CGRect(x: bx - s * 0.03, y: by + bh, width: bw + s * 0.06, height: s * 0.035))
    // окна: часть горит (агенты работают)
    let cols = 4, rows = 5
    let gx = bw * 0.1, gy = bh * 0.07
    let ww = (bw - gx * CGFloat(cols + 1)) / CGFloat(cols), wh = (bh - gy * CGFloat(rows + 1)) / CGFloat(rows)
    let lit: Set<Int> = [1, 2, 5, 7, 8, 10, 13, 14, 15, 18]
    for row in 0..<rows {
        for col in 0..<cols {
            let i = row * cols + col
            if lit.contains(i) { ctx.setFillColor(CGColor(red: 1.0, green: 0.84, blue: 0.45, alpha: 1)) }
            else { ctx.setFillColor(CGColor(red: 0.27, green: 0.31, blue: 0.42, alpha: 1)) }
            let x = bx + gx + CGFloat(col) * (ww + gx), y = by + gy + CGFloat(row) * (wh + gy)
            ctx.fill(CGRect(x: x, y: y, width: ww, height: wh))
        }
    }
    ctx.restoreGState()
    guard let img = ctx.makeImage() else { return nil }
    let rep = NSBitmapImageRep(cgImage: img)
    return rep.representation(using: .png, properties: [:])
}

let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "AppIcon.iconset"
try? FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)
for (base, scales) in [(16, [1, 2]), (32, [1, 2]), (128, [1, 2]), (256, [1, 2]), (512, [1, 2])] {
    for sc in scales {
        let name = sc == 1 ? "icon_\(base)x\(base).png" : "icon_\(base)x\(base)@2x.png"
        guard let d = render(base * sc) else { FileHandle.standardError.write(Data("не нарисовано \(name)\n".utf8)); exit(1) }
        try! d.write(to: URL(fileURLWithPath: out).appendingPathComponent(name))
    }
}
print("значок: \(out)")
