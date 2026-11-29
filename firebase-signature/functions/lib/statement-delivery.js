// 送件方式與信件內容。不含寄信與畫面。LINE 是否已綁定，只看這張帳單有沒有填 LINE 收件名稱。
import { statementFileBase, statementFileLabel, statementPeriodParts } from './statement-case.js';

export function resolveSendMethod(choice, lineBound) {
    if (choice === 'invalid') return 'invalid';
    if (choice === 'email') return 'email';
    if (choice === 'line') return 'line';
    return lineBound ? 'line' : 'email';
}

export function statementMailContent(snapshot) {
    const label = statementFileLabel(snapshot);
    const period = statementPeriodParts(snapshot?.endDate);
    const filename = `${statementFileBase(snapshot)}.pdf`;
    const subject = period
        ? `百麒國際 ${label} ${period.roc}年${period.month}月 對帳單`
        : `百麒國際 ${label} 對帳單`;
    const when = period ? `${period.roc}年${period.month}月` : '';
    const text = `您好，\n\n附上${label}${when ? ` ${when}` : ''}對帳單，請查收。\n如有疑問，請再與我們聯繫。\n\n百麒國際`;
    return { subject, text, filename, label };
}

export async function deliverStatementEmail({ transport, from, snapshot, recipients, pdfBytes }) {
    const list = Array.isArray(recipients) ? recipients.map(item => String(item || '').trim()).filter(Boolean) : [];
    if (!list.length) throw new Error('客戶資料表沒有對帳單信箱，也沒有電子信箱，不能寄出。');
    if (!pdfBytes?.length) throw new Error('對帳單 PDF 沒有產生，這封沒有寄出。');
    const mail = statementMailContent(snapshot);
    await transport.sendMail({
        from,
        to: list.join(', '),
        subject: mail.subject,
        text: mail.text,
        attachments: [{ filename: mail.filename, content: pdfBytes, contentType: 'application/pdf' }],
    });
    return { subject: mail.subject, filename: mail.filename, recipients: list };
}
