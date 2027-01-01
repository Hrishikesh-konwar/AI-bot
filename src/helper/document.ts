import { extname } from 'node:path';
import { FormatError, InvalidPDFException, PasswordException, PDFParse } from 'pdf-parse';

export class DocumentUploadError extends Error {}

export async function readDocument(file: Express.Multer.File): Promise<{ text: string; source: string }> {
    const extension = extname(file.originalname).toLowerCase();
    let text: string;

    if (extension === '.txt' || extension === '.md') {
        try {
            text = new TextDecoder('utf-8', { fatal: true }).decode(file.buffer);
        } catch (error) {
            if (!(error instanceof TypeError)) throw error;
            throw new DocumentUploadError('Text files must be valid UTF-8');
        }
    } else if (extension === '.pdf') {
        const parser = new PDFParse({ data: file.buffer });
        try {
            const result = await parser.getText();
            text = result.pages.map((page) => page.text).join('\n\n');
        } catch (error) {
            if (error instanceof InvalidPDFException || error instanceof PasswordException || error instanceof FormatError) {
                throw new DocumentUploadError('PDF is invalid or password-protected');
            }
            throw error;
        } finally {
            await parser.destroy();
        }
    } else {
        throw new DocumentUploadError('Only PDF, TXT, and Markdown files are supported');
    }

    if (!text.trim()) throw new DocumentUploadError('Document contains no extractable text');
    return { text, source: file.originalname };
}
