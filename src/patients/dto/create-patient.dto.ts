import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsInt, IsNotEmpty, IsOptional, IsString, MinLength } from "class-validator";

export class CreatePatientDto{
    @ApiPropertyOptional({ example: 'hospital-uuid', description: "Required for ADMIN/SUPERADMIN" })
    @IsOptional()
    @IsString()
    hospitalId?: string;

    @ApiProperty({ example: 'John Doe' })
    @IsString()
    @MinLength(3)
    @IsNotEmpty()
    name: string;

    // optional: the client's claims data often has no age
    @ApiPropertyOptional({ example: 35 })
    @IsOptional()
    @IsInt()
    age?: number | null;

    @ApiPropertyOptional({ example: 'folder/lab_report.pdf' })
    @IsOptional()
    @IsString()
    fileName?: string;

    @ApiPropertyOptional({ example: 'https://files.example.com/folder/lab_report.pdf' })
    @IsOptional()
    @IsString()
    url?: string;
}